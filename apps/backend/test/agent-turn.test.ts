import assert from "node:assert/strict";
import { test } from "node:test";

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
});

const { activeTurns, stopAgentTurn, withAgentTurn } = await import("../src/agent/turn.ts");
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
