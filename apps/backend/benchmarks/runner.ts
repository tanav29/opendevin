import { createInterface } from "node:readline";
import { streamAgent } from "../src/agent.js";
import { resolveChatModel } from "../src/config.js";
import type { SandboxResult } from "../src/sandbox-command.js";
import { workspaceTools } from "../src/tools.js";

const lines = createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

async function receive() {
  const next = await lines.next();
  if (next.done) throw new Error("Harbor closed the workspace connection.");
  return JSON.parse(next.value);
}

// Harbor executes every workspace operation inside the task container.
let queue = Promise.resolve();
function workspaceRequest<T>(request: object): Promise<T> {
  const pending = queue.then(async () => {
    send(request);
    const response = await receive();
    if (response.error) throw new Error(response.error);
    return response.value as T;
  });
  queue = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}

try {
  const configured = resolveChatModel();
  const baseURL = process.env.OPENDEVIN_BENCH_BASE_URL;
  // Keep the production API key out of an alternate inference endpoint.
  const apiKey = baseURL ? process.env.OPENDEVIN_BENCH_API_KEY || "local" : configured.apiKey;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is required.");
  const { instruction, workspacePath } = await receive();
  const read = (path: string) => workspaceRequest<string>({ op: "read", path });
  const tools = workspaceTools({
    run: (command, timeoutMs) => workspaceRequest<SandboxResult>({ op: "run", command, timeoutMs }),
    read,
    write: (path, content) => workspaceRequest({ op: "write", path, content }),
  });
  const result = streamAgent({
    modelId: baseURL ? process.env.MODEL || configured.modelId : configured.modelId,
    apiKey,
    baseURL,
    workspacePath,
    repo: null,
    branch: "",
    modelHistory: [{ role: "user", content: instruction }],
    tools,
    projectInstructions: await read("AGENTS.md").then(
      (text) => text.slice(0, 20_000),
      () => "",
    ),
  });
  for await (const part of result.fullStream) {
    if (part.type === "error") throw part.error;
  }
  const [text, usage, steps, finishReason] = await Promise.all([
    result.text,
    result.totalUsage,
    result.steps,
    result.finishReason,
  ]);
  send({ text, usage, steps: steps.length, finishReason });
} catch (error) {
  send({ error: error instanceof Error ? error.message : "Agent failed." });
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
}
