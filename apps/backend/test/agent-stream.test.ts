import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { streamText, type TextStreamPart, type ToolSet } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV2 } from "ai/test";
import { CommandExitError, type CommandStartOpts, type Sandbox } from "e2b";
import type { Response } from "express";
import { AGENT_STOP, sanitizeToolHistory } from "../src/agent.js";
import {
  activeTurns,
  claimAgentTurn,
  drainAgentStream,
  pipeAgentUIMessageStream,
  releaseAgentTurn,
  stopAgentTurn,
} from "../src/chat.js";
import { sandboxTools } from "../src/tools.js";

function stream(parts: TextStreamPart<ToolSet>[]) {
  return {
    fullStream: (async function* () {
      for (const part of parts) yield part;
    })(),
    response: Promise.resolve({ messages: [] }),
    text: Promise.resolve(""),
    totalUsage: Promise.resolve(undefined),
  };
}

test("does not treat a generic tool-only stream as an assistant response", async () => {
  let visible = "";
  const result = await drainAgentStream(
    stream([
      {
        type: "tool-call",
        toolCallId: "read",
        toolName: "read_file",
        input: { path: "README.md" },
      },
      {
        type: "tool-result",
        toolCallId: "read",
        toolName: "read_file",
        input: { path: "README.md" },
        output: "contents",
      },
    ]),
    (chunk) => {
      visible += chunk;
    },
  );
  assert.equal(result.visibleText, "");
  assert.match(visible, /data-tool="call"/);
  assert.equal(result.text, visible);
});

test("keeps clarification questions as visible assistant output", async () => {
  const result = await drainAgentStream(
    stream([
      {
        type: "tool-call",
        toolCallId: "ask",
        toolName: "ask_user",
        input: { question: "Which option?" },
      },
    ]),
    () => undefined,
  );
  assert.match(result.visibleText, /data-question/);
});

test("keeps model text as visible assistant output", async () => {
  const result = await drainAgentStream(
    stream([{ type: "text-delta", id: "text", text: "Done." }]),
    () => undefined,
  );
  assert.equal(result.visibleText, "Done.");
});

test("streams a download card for shared files without exposing tool markers", async () => {
  let streamed = "";
  const result = await drainAgentStream(
    stream([
      {
        type: "tool-call",
        toolCallId: "share",
        toolName: "share_file",
        input: { path: "report.txt" },
      },
      {
        type: "tool-result",
        toolCallId: "share",
        toolName: "share_file",
        input: { path: "report.txt" },
        output: `__FILE__${JSON.stringify({
          name: "report.txt",
          path: "report.txt",
          url: "https://example.com/report.txt",
          size: 12,
        })}`,
      },
    ]),
    (chunk) => {
      streamed += chunk;
    },
  );
  assert.match(result.visibleText, /data-file=/);
  assert.match(streamed, /data-file=/);
  assert.doesNotMatch(streamed, /data-tool/);
});

test("propagates SDK stream errors", async () => {
  const error = new Error("Provider unavailable");
  await assert.rejects(
    drainAgentStream(stream([{ type: "error", error }]), () => undefined),
    error,
  );
});

test("streams and persists tool suggestions outside the tool details", async () => {
  const suggestion = 'Check <input> & the user\'s "settings"';
  const output = { suggestions: [suggestion, "Run tests", suggestion, " ", null, 42] };
  for (const value of [output, JSON.stringify(output)]) {
    let streamed = "";
    const result = await drainAgentStream(
      stream([
        { type: "tool-call", toolCallId: "suggest", toolName: "review", input: {} },
        {
          type: "tool-result",
          toolCallId: "suggest",
          toolName: "review",
          input: {},
          output: value,
        },
      ]),
      (chunk) => {
        streamed += chunk;
      },
    );
    const payload = streamed.match(/<div data-suggestions='(.*)'>/)?.[1];
    assert.ok(payload);
    assert.deepEqual(JSON.parse(payload.replace(/&#39;/g, "'")), [suggestion, "Run tests"]);
    assert.doesNotMatch(payload, /[<>&](?!#39;)/);
    assert.ok(streamed.indexOf("</details>") < streamed.indexOf("data-suggestions"));
    assert.match(result.visibleText, /data-suggestions/);
    assert.equal(result.text, streamed);
  }
});

test("ignores unrelated or malformed tool outputs when looking for suggestions", async () => {
  for (const output of ["plain text", "{", null, {}, { suggestions: "Run tests" }]) {
    const result = await drainAgentStream(
      stream([
        { type: "tool-result", toolCallId: "read", toolName: "read_file", input: {}, output },
      ]),
      () => undefined,
    );
    assert.doesNotMatch(result.text, /data-suggestions/);
    assert.equal(result.visibleText, "");
  }
});

test("does not persist an aborted stream as a completed reply", async () => {
  await assert.rejects(
    drainAgentStream(
      stream([{ type: "text-delta", id: "text", text: "Still working." }, { type: "abort" }]),
      () => undefined,
    ),
    { name: "AbortError" },
  );
});

test("keeps a stopped turn reserved until its owner finishes", () => {
  const controller = claimAgentTurn("stopping", "chat")!;
  try {
    assert.equal(stopAgentTurn("stopping"), true);
    assert.equal(controller.signal.aborted, true);
    assert.equal(claimAgentTurn("stopping", "chat"), null);
    releaseAgentTurn("stopping", new AbortController());
    assert.equal(activeTurns.has("stopping"), true);
  } finally {
    releaseAgentTurn("stopping", controller);
  }
  assert.equal(activeTurns.has("stopping"), false);
});

test("keeps a disconnected turn reserved until the server finishes aborting it", async (t) => {
  const sessionId = "disconnected-chat";
  const controller = claimAgentTurn(sessionId, "chat")!;
  const disconnected = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const abort = Promise.withResolvers<void>();
  const client = new AbortController();
  let streamError: unknown;
  controller.signal.addEventListener("abort", () => abort.resolve(), { once: true });
  const server = createServer((_request, response) => {
    response.once("close", () => disconnected.resolve());
    const result = {
      ...stream([]),
      fullStream: (async function* () {
        await abort.promise;
        yield { type: "abort" as const };
      })(),
    };
    void pipeAgentUIMessageStream(
      result,
      response as Response,
      async () => assert.fail("An aborted turn cannot finish successfully"),
      undefined,
      async (error) => {
        streamError = error;
      },
    ).finally(() => {
      releaseAgentTurn(sessionId, controller);
      finished.resolve();
    });
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    client.abort();
    controller.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, "listening");

  const { port } = server.address() as AddressInfo;
  await fetch(`http://127.0.0.1:${port}`, { signal: client.signal });
  client.abort();
  await disconnected.promise;
  await setImmediate();

  assert.equal(stopAgentTurn(sessionId), true);
  await finished.promise;
  assert(streamError instanceof DOMException && streamError.name === "AbortError");
  assert.equal(activeTurns.has(sessionId), false);
});

test("reports the SDK token totals across all steps", async () => {
  const usage = { inputTokens: 120, outputTokens: 30, totalTokens: 150 };
  const result = await drainAgentStream(
    {
      ...stream([]),
      totalUsage: Promise.resolve(usage),
    },
    () => undefined,
  );
  assert.deepEqual(result.usage, usage);
});

test("the SDK stops after asking a blocking question without another model call", async () => {
  const model = new MockLanguageModelV2({
    doStream: {
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        {
          type: "tool-call",
          toolCallId: "ask",
          toolName: "ask_user",
          input: JSON.stringify({ question: "Which target?", options: ["Web", "Mobile"] }),
        },
        {
          type: "finish",
          finishReason: "tool-calls",
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        },
      ]),
    },
  });
  const { ask_user } = sandboxTools({} as Sandbox, "/workspace");
  const result = streamText({
    model,
    prompt: "Ask me which target.",
    tools: { ask_user },
    stopWhen: AGENT_STOP,
  });
  const turn = await drainAgentStream(result, () => undefined);
  assert.equal(model.doStreamCalls.length, 1);
  assert.match(turn.visibleText, /Which target/);
  assert.equal(turn.usage?.totalTokens, 15);
});

test("streams and replays redacted, bounded command activity with its exit status", async () => {
  for (const [output, failed] of [
    ["exit=0\nstdout:\nok", false],
    ["exit=1\nstderr:\nTOKEN=hidden-value", true],
    ["exit=0", false],
    ["exit=0\nstdout:\n" + "x".repeat(30000), false],
  ] as const) {
    let live = "";
    const result = await drainAgentStream(
      stream([
        {
          type: "tool-call",
          toolCallId: "cmd",
          toolName: "run_command",
          input: { command: "echo hidden-value" },
        },
        { type: "tool-result", toolCallId: "cmd", toolName: "run_command", input: {}, output },
        { type: "text-delta", id: "t", text: "Done" },
      ]),
      (chunk) => {
        live += chunk;
      },
      undefined,
      ["hidden-value"],
    );
    assert.equal(result.text, live);
    assert.equal(live.includes('data-tool-status="failed"'), failed);
    assert.match(live, /data-tool-output=/);
    assert.doesNotMatch(live, /hidden-value/);
    assert.ok(live.length < 13000);
    if (output.length > 30000) assert.match(live, /output truncated/);
  }
});

test(
  "delivers command logs before exit and associates overlapping calls with their own results",
  {
    timeout: 5000,
  },
  async () => {
    const finish = Promise.withResolvers<void>();
    const live = Promise.withResolvers<void>();
    const model = new MockLanguageModelV2({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          {
            type: "tool-call",
            toolName: "read_files",
            toolCallId: "read",
            input: JSON.stringify({ files: [{ path: "src/one.ts" }, { path: "src/two.ts" }] }),
          },
          ...["first", "second"].map((command) => ({
            type: "tool-call" as const,
            toolCallId: command,
            toolName: "run_command",
            input: JSON.stringify({ command }),
          })),
          {
            type: "finish",
            finishReason: "tool-calls",
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          },
        ]),
      },
    });
    const sandbox = {
      files: { read: async () => "file contents" },
      commands: {
        run: async (command: string, options: CommandStartOpts) => {
          if (command === "first") {
            options.onStdout?.("running-first\nhidden-");
            options.onStdout?.("value\n-----BEGIN PRIVATE KEY-----\n");
            options.onStdout?.("private-material\n-----END PRIVATE KEY-----\n");
            options.onStderr?.("warning-first\n");
            await finish.promise;
            return { exitCode: 0, stdout: "final-first\nhidden-value", stderr: "" };
          }
          throw new CommandExitError({ exitCode: 2, stdout: "", stderr: "final-second" });
        },
      },
    } as Sandbox;
    const { read_files, run_command } = sandboxTools(sandbox, "/workspace", ["hidden-value"]);
    const result = streamText({
      model,
      prompt: "Read two files and run both.",
      tools: { read_files, run_command },
    });
    const updates: Array<{ argument: string; output?: string; state: string }> = [];
    const streamed = drainAgentStream(
      result,
      () => undefined,
      undefined,
      ["hidden-value"],
      (activity) => {
        updates.push(activity);
        if (activity.argument === "first" && activity.output?.includes("running-first"))
          live.resolve();
      },
    );
    try {
      await live.promise;
      const running = updates.find((update) => update.output?.includes("running-first"));
      assert.equal(running?.state, "running");
      assert.match(running?.output ?? "", /\[stderr\] warning-first/);
      assert.doesNotMatch(running?.output ?? "", /hidden-|private-material/);
      assert.equal(
        updates.some((activity) => activity.argument === "first" && activity.state === "complete"),
        false,
      );
    } finally {
      finish.resolve();
    }
    const turn = await streamed;
    assert.match(
      turn.text,
      /data-arg="src\/one.ts, src\/two.ts"(?:(?!<\/details>)[\s\S])*file contents/,
    );
    assert.match(turn.text, /data-arg="first"(?:(?!<\/details>)[\s\S])*final-first/);
    assert.match(turn.text, /data-arg="second"(?:(?!<\/details>)[\s\S])*final-second/);
    assert.ok(
      updates.some((activity) => activity.argument === "second" && activity.state === "error"),
    );
    assert.doesNotMatch(JSON.stringify(turn.messages), /running-first|hidden-value/);
  },
);

test("tool invocation errors have a distinct failure message", async () => {
  const result = await drainAgentStream(
    stream([
      { type: "tool-call", toolCallId: "cmd", toolName: "run_command", input: {} },
      {
        type: "tool-error",
        toolCallId: "cmd",
        toolName: "run_command",
        input: {},
        error: new Error("private"),
      },
    ]),
    () => undefined,
  );
  assert.match(result.text, /Tool invocation failed/);
  assert.match(result.text, /data-tool-status="failed"/);
  assert.doesNotMatch(result.text, /private/);
});

test("redacts tool history while retaining messages for replay", () => {
  const messages = [
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "1",
          toolName: "run_command",
          input: { command: "echo known-secret" },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "1",
          toolName: "run_command",
          output: { type: "text", value: "exit=1\nstderr:\nBearer abc123 known-secret" },
        },
      ],
    },
  ] as Parameters<typeof sanitizeToolHistory>[0];
  const replay = JSON.stringify(sanitizeToolHistory(messages, ["known-secret"]));
  assert.doesNotMatch(replay, /known-secret|abc123/);
  assert.match(replay, /exit=1/);
  assert.match(replay, /redacted/);
});
