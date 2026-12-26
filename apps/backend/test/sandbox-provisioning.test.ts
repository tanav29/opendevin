import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Sandbox } from "e2b";

Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  BETTER_AUTH_SECRET: "sandbox-provisioning-test-secret-0123456789",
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

const projectSession = {
  findUnique: async () => {
    throw new Error("Unexpected session read");
  },
  updateMany: async (_args: { data: { sandboxStatus: string; diffBaseCommit?: string } }) => {
    throw new Error("Unexpected session update");
  },
};
const sandboxLease = {
  updateMany: async () => ({ count: 1 }),
  update: async () => ({}),
  deleteMany: async (_args: { where: { sandboxId?: string | null; id?: string } }) => ({
    count: 1,
  }),
};
Object.assign(globalThis, { prisma: { projectSession, sandboxLease } });
const { cancelSandboxProvisioning, provisionSandbox } = await import("../src/agent/sandbox.ts");

const sessionId = "session-test";
const leaseId = "lease-test";
const sandboxId = "sandbox-test";
const commandResult = { exitCode: 0, stdout: "base-commit\n", stderr: "" };

function stubProvisioning(
  t: TestContext,
  { setupScript = "", run = async (_command: string) => commandResult, failAt = "" } = {},
) {
  t.mock.method(projectSession, "findUnique", async () => ({
    sandboxStatus: "creating",
    status: "queued",
    sandboxId: "",
    project: { repo: "", setupScript },
  }));
  const updateMany = t.mock.method(
    projectSession,
    "updateMany",
    async ({ data }: Parameters<typeof projectSession.updateMany>[0]) => {
      if (data.sandboxStatus === failAt) throw new Error("database write failed");
      return { count: 1 };
    },
  );
  t.mock.method(Sandbox, "create", async () => ({ sandboxId, commands: { run } }));
  const killed: string[] = [];
  t.mock.method(Sandbox, "kill", async (id: string) => {
    killed.push(id);
    return true;
  });
  return { updateMany, killed };
}

test("retains the sandbox after the session adopts it", async (t) => {
  const { updateMany, killed } = stubProvisioning(t);

  assert.equal(await provisionSandbox(sessionId, leaseId), true);
  assert.equal(updateMany.mock.calls.at(-1)?.arguments[0].data.diffBaseCommit, "base-commit");
  assert.deepEqual(killed, []);
});

test("does not create a sandbox after its slot was released", async (t) => {
  t.mock.method(sandboxLease, "updateMany", async () => ({ count: 0 }));
  const create = t.mock.method(Sandbox, "create", async () => {
    throw new Error("A sandbox would exceed the quota");
  });

  assert.equal(await provisionSandbox(sessionId, leaseId), false);
  assert.equal(create.mock.callCount(), 0);
});

for (const failAt of ["setting-up", "ready"]) {
  test(`kills the sandbox after a database failure writing ${failAt}`, async (t) => {
    const { updateMany, killed } = stubProvisioning(t, { failAt });

    const release = t.mock.method(sandboxLease, "deleteMany");
    assert.equal(await provisionSandbox(sessionId, leaseId), false);
    assert.deepEqual(killed, [sandboxId]);
    assert.deepEqual(release.mock.calls[0]?.arguments[0].where, { sandboxId });
    assert.deepEqual(updateMany.mock.calls.at(-1)?.arguments[0].data, {
      sandboxId: "",
      sandboxStatus: "error",
      status: "failed",
      lastError: "database write failed",
    });
  });
}

test("kills the sandbox when cancellation arrives during setup", async (t) => {
  const setupStarted = Promise.withResolvers<void>();
  const setupFinished = Promise.withResolvers<void>();
  const { updateMany, killed } = stubProvisioning(t, {
    setupScript: "test-setup",
    run: async (command) => {
      if (command === "test-setup") {
        setupStarted.resolve();
        await setupFinished.promise;
      }
      return commandResult;
    },
  });

  const provisioning = provisionSandbox(sessionId, leaseId);
  await Promise.race([setupStarted.promise, provisioning]);
  cancelSandboxProvisioning(sessionId);
  setupFinished.resolve();

  assert.equal(await provisioning, false);
  assert.deepEqual(killed, [sandboxId]);
  assert.equal(updateMany.mock.callCount(), 1);
});
