import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CommandExitError, Sandbox } from "e2b";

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
const { cancelSandboxProvisioning, cloneRepo, failStaleProvisioning, provisionSandbox } =
  await import("../src/agent/sandbox.ts");

const sessionId = "session-test";
const leaseId = "lease-test";
const sandboxId = "sandbox-test";
const commandResult = { exitCode: 0, stdout: "base-commit\n", stderr: "" };

test("marks an abandoned creation as failed without overwriting a changed session", async (t) => {
  const update = t.mock.method(projectSession, "updateMany", async () => ({ count: 1 }));
  const session = {
    id: sessionId,
    status: "queued",
    sandboxStatus: "creating",
    updatedAt: new Date(Date.now() - 121_000),
  };
  assert.equal(await failStaleProvisioning(session), true);
  assert.deepEqual(update.mock.calls[0]?.arguments[0].where, session);
  assert.equal(update.mock.calls[0]?.arguments[0].data.sandboxStatus, "error");
  assert.equal(await failStaleProvisioning({ ...session, updatedAt: new Date() }), false);
  assert.equal(update.mock.callCount(), 1);
});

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

test("initializes an empty Git workspace before running project setup", async (t) => {
  const commands: string[] = [];
  stubProvisioning(t, {
    setupScript: "test-setup",
    run: async (command) => {
      commands.push(command);
      return commandResult;
    },
  });

  assert.equal(await provisionSandbox(sessionId, leaseId), true);
  const setupIndex = commands.indexOf("test-setup");
  assert.ok(setupIndex > 0);
  assert.match(commands[setupIndex - 1], /^git init --initial-branch='main' -- /);
});

test("private clone fallback checks out the fetched branch without saving credentials in origin", async () => {
  const token = "test-github-token";
  const calls: { command: string; envs?: Record<string, string> }[] = [];
  const sandbox = {
    commands: {
      async run(command: string, options?: { envs?: Record<string, string> }) {
        calls.push({ command, envs: options?.envs });
        if (
          command.startsWith("git clone") &&
          (command.includes("--branch") || !options?.envs?.GIT_CONFIG_VALUE_0)
        ) {
          throw new CommandExitError({ exitCode: 128, stderr: "Clone failed", stdout: "" });
        }
        return commandResult;
      },
    },
  } as unknown as Sandbox;

  assert.equal(await cloneRepo(sandbox, "https://github.com/example/repo", "feature", token), true);
  const clones = calls.filter(({ command }) => command.startsWith("git clone"));
  assert.equal(clones.length, 4);
  for (const { command } of clones) {
    assert.match(command, /'https:\/\/github\.com\/example\/repo'/);
    assert.ok(!command.includes(token));
  }
  const fetch = calls.find(({ command }) => command.startsWith("git fetch"));
  assert.equal(fetch?.command, "git fetch --depth 1 origin 'refs/heads/feature'");
  assert.equal(fetch.envs?.GIT_CONFIG_KEY_0, "http.https://github.com/.extraHeader");
  assert.equal(
    fetch.envs?.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`,
  );
  assert.equal(calls.at(-1)?.command, "git checkout -B 'feature' FETCH_HEAD");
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
