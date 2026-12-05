import assert from "node:assert/strict";
import { once } from "node:events";
import { after, mock, test } from "node:test";
import { createClient, RedisClient } from "@redis/client";

const redisUrl = process.env.TEST_REDIS_URL;
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  BETTER_AUTH_SECRET: "agent-turn-test-secret-0123456789",
  BETTER_AUTH_URL: "http://localhost:3001",
  FRONTEND_ORIGINS: "http://localhost:3000",
  PORT: "3001",
  GITHUB_CLIENT_ID: "test",
  GITHUB_CLIENT_SECRET: "test",
  MODEL: "test",
  OPENROUTER_API_KEY: "test",
  E2B_API_KEY: "test",
  EXA_API_KEY: "test",
  REDIS_URL: redisUrl ?? "",
});

const { activeTurns, stopAgentTurn, withAgentTurn } = await import("../src/agent/turn.ts");
const { readLiveReply, requestLiveStop } = await import("../src/lib/live-reply.ts");

if (redisUrl) {
  type Client = InstanceType<typeof RedisClient>;
  const clients = new Set<Client>();
  const connect = RedisClient.prototype.connect;
  mock.method(RedisClient.prototype, "connect", function (this: Client) {
    clients.add(this);
    return connect.call(this);
  });
  after(() => {
    for (const client of clients) {
      if (client.isOpen) client.destroy();
    }
    mock.restoreAll();
  });
}

test("local stop keeps the turn reserved until its work settles", async () => {
  const sessionId = crypto.randomUUID();
  const started = Promise.withResolvers<AbortSignal>();
  const persisted = Promise.withResolvers<void>();
  const running = withAgentTurn(sessionId, "initial", async ({ controller }) => {
    started.resolve(controller.signal);
    await persisted.promise;
  });

  try {
    const signal = await Promise.race([
      started.promise,
      running.then(() => assert.fail("Turn finished before it started")),
    ]);
    assert.equal(stopAgentTurn(sessionId), true);
    assert.equal(signal.aborted, true);
    assert.equal(await withAgentTurn(sessionId, "chat", async () => {}), "local-busy");
  } finally {
    persisted.resolve();
    assert.equal(await running, "ran");
  }
  assert.equal(activeTurns.has(sessionId), false);
});

test("a rejected turn releases its reservation and preserves the original error", async () => {
  const sessionId = crypto.randomUUID();
  const failure = new Error("persistence failed");
  await assert.rejects(
    withAgentTurn(sessionId, "chat", async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(await withAgentTurn(sessionId, "chat", async () => {}), "ran");
});

test(
  "Redis publishes batched updates, signals remote stop, and clears the reply after settlement",
  {
    skip: !redisUrl,
  },
  async () => {
    const sessionId = crypto.randomUUID();
    const started = Promise.withResolvers<AbortSignal>();
    const persisted = Promise.withResolvers<void>();
    const running = withAgentTurn(sessionId, "chat", async ({ controller, reply }) => {
      reply.append("Partial reply");
      reply.recordTool({ id: "tool", name: "test", argument: "", state: "running" });
      started.resolve(controller.signal);
      await persisted.promise;
    });

    try {
      const signal = await Promise.race([
        started.promise,
        running.then(() => assert.fail("Turn finished before it started")),
      ]);
      assert.equal(await requestLiveStop(sessionId), true);
      if (!signal.aborted) await once(signal, "abort", { signal: AbortSignal.timeout(5000) });
      const snapshot = await readLiveReply(sessionId);
      assert.equal(snapshot?.content, "Partial reply");
      assert.equal(snapshot.tools[0]?.id, "tool");
      assert.equal(activeTurns.has(sessionId), true);
    } finally {
      persisted.resolve();
      assert.equal(await running, "ran");
    }
    assert.equal(await readLiveReply(sessionId), null);
    assert.equal(activeTurns.has(sessionId), false);
  },
);

test(
  "a Redis claim from another process keeps its reply and releases the local reservation",
  {
    skip: !redisUrl,
  },
  async () => {
    const client = createClient({ url: redisUrl });
    await client.connect();
    const sessionId = crypto.randomUUID();
    const key = `opendevin:live-reply:{${sessionId}}`;
    const remoteReply = { id: crypto.randomUUID(), kind: "chat", content: "remote", tools: [] };
    try {
      await client.set(key, JSON.stringify(remoteReply), { EX: 60 });
      const result = await withAgentTurn(sessionId, "initial", async () => assert.fail("Turn ran"));
      assert.equal(result, "remote-busy");
      assert.equal(activeTurns.has(sessionId), false);
      assert.deepEqual(await readLiveReply(sessionId), remoteReply);
    } finally {
      await client.del(key);
      client.destroy();
    }
  },
);
