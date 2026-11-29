import { createClient } from "@redis/client";
import { LIMITS } from "../config.ts";
import type { TurnKind } from "./lifecycle.ts";

export type ToolActivity = {
  id: string;
  name: string;
  argument: string;
  output?: string;
  state: "running" | "complete" | "error";
};

type LiveReply = {
  id: string;
  kind: TurnKind;
  content: string;
  tools: ToolActivity[];
};

const REPLY_TTL_SECONDS = 60;
const WRITE_INTERVAL_MS = 1000;
const redisUrl = process.env.REDIS_URL?.trim();
function createRedis(url: string) {
  return createClient({
    url,
    socket: { connectTimeout: 1000, reconnectStrategy: false },
    disableOfflineQueue: true,
    commandOptions: { timeout: 1000, rejectInFlight: true },
  }).on("error", () => {});
}

type RedisClient = ReturnType<typeof createRedis>;
let redis: RedisClient | undefined;
let connecting: Promise<unknown> | undefined;
let reportedError = false;

async function withRedis<T>(command: (client: RedisClient) => Promise<T>) {
  if (!redisUrl) return undefined;
  try {
    redis ??= createRedis(redisUrl);
    if (!redis.isReady) {
      connecting ??= redis.connect().finally(() => {
        connecting = undefined;
      });
      await connecting;
    }
    const result = await command(redis);
    reportedError = false;
    return result;
  } catch {
    if (!reportedError) console.error("Live reply Redis is unavailable");
    reportedError = true;
    return undefined;
  }
}

function replyKey(sessionId: string) {
  return `opendevin:live-reply:{${sessionId}}`;
}

export async function readLiveReply(sessionId: string): Promise<LiveReply | null> {
  return (
    (await withRedis(async (client) => {
      const value = await client.get(replyKey(sessionId));
      return value ? (JSON.parse(value) as LiveReply) : null;
    })) ?? null
  );
}

export async function requestLiveStop(sessionId: string): Promise<boolean> {
  const key = replyKey(sessionId);
  const reply = await readLiveReply(sessionId);
  if (!reply) return false;
  const result = await withRedis((client) =>
    client.set(`${key}:stop:${reply.id}`, "1", { EX: REPLY_TTL_SECONDS }),
  );
  return result === "OK";
}

export async function openLiveReply(
  sessionId: string,
  kind: TurnKind,
  controller: AbortController,
) {
  const key = replyKey(sessionId);
  const id = crypto.randomUUID();
  const stopKey = `${key}:stop:${id}`;
  const snapshot: LiveReply = { id, kind, content: "", tools: [] };
  const claimed = await withRedis((client) =>
    client.set(key, JSON.stringify(snapshot), { NX: true, EX: REPLY_TTL_SECONDS }),
  );
  if (claimed === null) return null;

  const tools = new Map<string, ToolActivity>();
  let dirty = false;
  let pending: Promise<unknown> | undefined;
  let timer: NodeJS.Timeout | undefined;
  if (claimed === "OK") {
    // Batch deltas and refresh the expiry during long tool calls.
    timer = setInterval(() => {
      if (pending) return;
      const value = dirty ? JSON.stringify({ ...snapshot, tools: [...tools.values()] }) : "";
      dirty = false;
      pending = withRedis((client) =>
        client.eval(
          `local current = redis.call('GET', KEYS[1])
           if not current or cjson.decode(current).id ~= ARGV[1] then return 0 end
           if ARGV[2] == '' then
             redis.call('EXPIRE', KEYS[1], ARGV[3])
           else
             redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
           end
           return redis.call('EXISTS', KEYS[2])`,
          { keys: [key, stopKey], arguments: [id, value, String(REPLY_TTL_SECONDS)] },
        ),
      )
        .then((stopped) => {
          if (stopped === undefined && value) dirty = true;
          if (stopped === 1) controller.abort();
        })
        .finally(() => {
          pending = undefined;
        });
    }, WRITE_INTERVAL_MS);
    timer.unref();
  }

  return {
    id,
    append(delta: string) {
      const text = delta.slice(0, LIMITS.replyChars - snapshot.content.length);
      if (text) {
        snapshot.content += text;
        dirty = true;
      }
    },
    recordTool(activity: ToolActivity) {
      tools.set(activity.id, activity);
      dirty = true;
      if (tools.size > 8) tools.delete(tools.keys().next().value!);
    },
    async close() {
      if (!timer) return;
      clearInterval(timer);
      await pending;
      await withRedis((client) =>
        client.eval(
          `local current = redis.call('GET', KEYS[1])
         if current and cjson.decode(current).id == ARGV[1] then redis.call('DEL', KEYS[1]) end
         return redis.call('DEL', KEYS[2])`,
          { keys: [key, stopKey], arguments: [id] },
        ),
      );
    },
  };
}

export type LiveReplyWriter = NonNullable<Awaited<ReturnType<typeof openLiveReply>>>;
