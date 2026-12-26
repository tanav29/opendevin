import {
  AuthenticationError,
  InvalidArgumentError,
  NotEnoughSpaceError,
  RateLimitError,
  Sandbox,
  SandboxError,
  SandboxNotFoundError,
  ServiceBusyError,
  TemplateError,
} from "e2b";
import { Effect, Either, Exit } from "effect";
import { prisma } from "../db/prisma.ts";
import { SANDBOX_TIMEOUT_MS, WORKSPACE_PATH } from "../config.ts";
import { githubTokenForUser } from "../lib/github.ts";
import { isRepoUrl, projectEnvVars, shellQuote } from "../lib/sanitize.ts";
import { readWorkspaceHead } from "../lib/workspace.ts";
import { HttpError, runSandbox } from "../lib/lib.ts";
export { runSandbox, type SandboxResult } from "../lib/lib.ts";

const activeProvisioning = new Set<string>();
const canceledProvisioning = new Set<string>();

export function cancelSandboxProvisioning(sessionId: string): void {
  if (activeProvisioning.has(sessionId)) canceledProvisioning.add(sessionId);
}

function provisioningCanceled(sessionId: string): boolean {
  return canceledProvisioning.has(sessionId);
}

const healthChecks = new Map<string, { expiresAt: number; result: Promise<boolean> }>();

export async function killSandbox(sandboxId: string): Promise<void> {
  if (!sandboxId) return;
  healthChecks.delete(sandboxId);
  try {
    await Sandbox.kill(sandboxId, { requestTimeoutMs: 5_000 });
  } catch (error) {
    if (!(error instanceof SandboxNotFoundError)) {
      throw new HttpError(502, "Could not stop the sandbox. Try again.");
    }
  }
  await prisma.sandboxLease.deleteMany({ where: { sandboxId } });
}

export async function stopSessionSandboxes(sessionId: string, currentSandboxId: string) {
  // A claim racing with this delete either loses its reservation or owns cleanup.
  await prisma.sandboxLease.deleteMany({ where: { sessionId, claimedAt: null } });
  const leases = await prisma.sandboxLease.findMany({
    where: { sessionId },
    select: { sandboxId: true },
  });
  const ids = new Set(leases.map((lease) => lease.sandboxId));
  ids.add(currentSandboxId);
  await Promise.all([...ids].map((id) => id && killSandbox(id)));
}

export async function cloneRepo(
  sandbox: Sandbox,
  repo: string,
  branch = "",
  token: string | null = null,
): Promise<boolean> {
  const url = repo.trim();
  const isGitHub = /^https:\/\/github\.com\//i.test(url);
  const cleanWorkspace = () =>
    sandbox.commands.run(
      `rm -rf ${shellQuote(WORKSPACE_PATH)} && mkdir -p ${shellQuote(WORKSPACE_PATH)}`,
    );
  const authEnv =
    token && isGitHub
      ? {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`,
        }
      : undefined;

  async function tryClone(targetBranch: string, credentials?: Record<string, string>) {
    const branchArg = targetBranch ? ` --branch ${shellQuote(targetBranch)}` : "";
    return runSandbox(
      sandbox,
      `git clone --depth 1${branchArg} -- ${shellQuote(url)} ${shellQuote(WORKSPACE_PATH)}`,
      "/tmp",
      120_000,
      { ...credentials, GIT_TERMINAL_PROMPT: "0" },
    );
  }

  async function clone(targetBranch: string) {
    await cleanWorkspace();
    const result = await tryClone(targetBranch);
    if (result.exitCode === 0 || !authEnv) return { result, credentials: undefined };
    await cleanWorkspace();
    return { result: await tryClone(targetBranch, authEnv), credentials: authEnv };
  }

  const selected = await clone(branch);
  if (selected.result.exitCode === 0) return Boolean(branch);

  // A new branch starts at the remote default branch. Confirm that the requested
  // branch is absent before using that base.
  if (branch) {
    const fallback = await clone("");
    if (fallback.result.exitCode === 0) {
      const run = (command: string) =>
        runSandbox(sandbox, command, WORKSPACE_PATH, 30_000, {
          ...fallback.credentials,
          GIT_TERMINAL_PROMPT: "0",
        });
      const ref = shellQuote(`refs/heads/${branch}`);
      const remote = await run(`git ls-remote --exit-code --refs origin ${ref}`);
      if (remote.exitCode === 0) {
        const fetched = await run(`git fetch --depth 1 origin ${ref}`);
        if (fetched.exitCode !== 0)
          throw new Error("Could not fetch the selected repository branch.");
      } else if (remote.exitCode !== 2) {
        throw new Error("Could not check whether the selected repository branch exists.");
      }
      const startPoint = remote.exitCode === 0 ? " FETCH_HEAD" : "";
      const checkout = await runSandbox(
        sandbox,
        `git checkout -B ${shellQuote(branch)}${startPoint}`,
        WORKSPACE_PATH,
      );
      if (checkout.exitCode === 0) return remote.exitCode === 0;
      throw new Error("Repository branch checkout failed.");
    }
  }
  throw new Error(
    isGitHub
      ? "Could not clone the repository. Check the URL and your GitHub repository access."
      : "Could not clone the repository. Check the URL and confirm the repository is accessible.",
  );
}

export async function ensureRipgrep(sandbox: Sandbox): Promise<void> {
  // Best-effort: E2B base images don't ship rg. Search falls back to grep,
  // so never fail provisioning when the install fails (offline, no apt, ...).
  try {
    await runSandbox(
      sandbox,
      "command -v rg >/dev/null 2>&1 || { sudo apt-get update -qq && sudo apt-get install -y -qq ripgrep || { apt-get update -qq && apt-get install -y -qq ripgrep; }; }",
      "/tmp",
      120_000,
    );
  } catch {
    // Ignore — search tool falls back to grep.
  }
}

export async function provisionSandbox(sessionId: string, leaseId: string): Promise<boolean> {
  if (activeProvisioning.has(sessionId)) return false;
  activeProvisioning.add(sessionId);
  try {
    return await provisionSandboxUnlocked(sessionId, leaseId);
  } finally {
    activeProvisioning.delete(sessionId);
    canceledProvisioning.delete(sessionId);
  }
}

const CREATE_REQUEST_TIMEOUT_MS = 30_000;

// Leave room for the provider request, repository retries, and setup commands.
// A process can disappear during any of these phases (for example on restart).
const PROVISIONING_PHASE_TIMEOUT_MS: Record<string, number> = {
  pending: 120_000,
  creating: 120_000,
  cloning: 15 * 60_000,
  "setting-up": 8 * 60_000,
};

export async function failStaleProvisioning(session: {
  id: string;
  status: string;
  sandboxStatus: string;
  updatedAt: Date;
}): Promise<boolean> {
  const timeout = PROVISIONING_PHASE_TIMEOUT_MS[session.sandboxStatus];
  if (session.status !== "queued" || !timeout || Date.now() - session.updatedAt.getTime() < timeout)
    return false;

  const result = await prisma.projectSession.updateMany({
    where: {
      id: session.id,
      status: "queued",
      sandboxStatus: session.sandboxStatus,
      updatedAt: session.updatedAt,
    },
    data: {
      status: "failed",
      sandboxStatus: "error",
      lastError: "Sandbox setup was interrupted or timed out. Reconnect the sandbox to try again.",
    },
  });
  return result.count === 1;
}

async function provisionSandboxUnlocked(sessionId: string, leaseId: string): Promise<boolean> {
  const now = new Date();
  const claimed = await prisma.sandboxLease.updateMany({
    where: { id: leaseId, sessionId, claimedAt: null, expiresAt: { gt: now } },
    data: {
      claimedAt: now,
      expiresAt: new Date(now.getTime() + SANDBOX_TIMEOUT_MS + CREATE_REQUEST_TIMEOUT_MS),
    },
  });
  if (!claimed.count) return false;
  const existing = await prisma.projectSession.findUnique({
    where: { id: sessionId },
    include: { project: true },
  });
  if (
    existing?.sandboxStatus !== "creating" ||
    existing.status !== "queued" ||
    provisioningCanceled(sessionId)
  ) {
    await prisma.sandboxLease.deleteMany({ where: { id: leaseId } });
    return false;
  }

  const repo = existing.project.repo?.trim();
  let createdSandboxId: string | undefined;
  let createAttempted = false;
  const create = Effect.tryPromise({
    try: async () => {
      if (!process.env.E2B_API_KEY) {
        throw new Error("E2B_API_KEY is not configured");
      }
      createAttempted = true;
      const sandbox = await Sandbox.create({
        timeoutMs: SANDBOX_TIMEOUT_MS,
        requestTimeoutMs: CREATE_REQUEST_TIMEOUT_MS,
      });
      createdSandboxId = sandbox.sandboxId;
      return sandbox;
    },
    catch: (error) => error,
  });
  const resource = Effect.acquireRelease(create, (sandbox, exit) =>
    // A successful result transfers ownership to the persisted session.
    Exit.isSuccess(exit) && exit.value === true
      ? Effect.void
      : Effect.promise(() =>
          killSandbox(sandbox.sandboxId)
            .then(() => prisma.sandboxLease.deleteMany({ where: { id: leaseId, sandboxId: null } }))
            .catch((error) => {
              console.error("Sandbox cleanup failed", { sessionId, error });
            }),
        ),
  );

  const configure = async (sandbox: Sandbox): Promise<boolean> => {
    await prisma.sandboxLease.update({
      where: { id: leaseId },
      data: { sandboxId: sandbox.sandboxId },
    });
    if (provisioningCanceled(sessionId)) return false;
    const published = await prisma.projectSession.updateMany({
      where: { id: sessionId, sandboxStatus: "creating", status: "queued" },
      data: {
        sandboxId: sandbox.sandboxId,
        sandboxStatus: isRepoUrl(repo) ? "cloning" : "setting-up",
        status: "queued",
      },
    });
    if (published.count !== 1 || provisioningCanceled(sessionId)) return false;
    await ensureRipgrep(sandbox);
    if (provisioningCanceled(sessionId)) return false;

    if (isRepoUrl(repo)) {
      try {
        const token = await githubTokenForUser(existing.project.userId);
        const selectedExists = await cloneRepo(sandbox, repo, existing.branch || "", token);
        if (provisioningCanceled(sessionId)) return false;
        if (existing.baseBranch && existing.baseBranch === existing.branch && !selectedExists) {
          await prisma.projectSession.update({
            where: { id: sessionId },
            data: { baseBranch: null },
          });
        }
      } catch (error) {
        throw error instanceof Error ? error : new Error("Repository clone failed");
      }
      if (provisioningCanceled(sessionId)) return false;
      const settingUp = await prisma.projectSession.updateMany({
        where: {
          id: sessionId,
          sandboxId: sandbox.sandboxId,
          sandboxStatus: "cloning",
          status: "queued",
        },
        data: { sandboxStatus: "setting-up", status: "queued" },
      });
      if (settingUp.count !== 1 || provisioningCanceled(sessionId)) return false;
    } else {
      const initialized = await runSandbox(
        sandbox,
        `git init --initial-branch=${shellQuote(existing.branch || "main")} -- ${shellQuote(WORKSPACE_PATH)}`,
        "/tmp",
      );
      if (initialized.exitCode !== 0) throw new Error("Could not initialize the empty workspace.");
      if (provisioningCanceled(sessionId)) return false;
    }

    // Project setup script (env install, e.g. `pnpm install`). Runs once after
    // clone so preview/dev and agent tools work without manual terminal steps.
    const setup = (existing.project as { setupScript?: string }).setupScript?.trim();
    const envs = projectEnvVars((existing.project as { envVars?: string }).envVars);
    if (setup) {
      const out = await runSandbox(
        sandbox,
        setup.slice(0, 2000),
        WORKSPACE_PATH,
        300_000,
        envs,
      ).catch((error: unknown) => {
        throw new Error(
          error instanceof Error ? `Setup failed: ${error.message}`.slice(0, 500) : "Setup failed",
        );
      });
      if (provisioningCanceled(sessionId)) return false;
      if (out.exitCode !== 0) {
        throw new Error(
          `Setup script exited ${out.exitCode}: ${(out.stderr || out.stdout).slice(0, 500)}`,
        );
      }
    }

    const diffBaseCommit = await readWorkspaceHead(sandbox, WORKSPACE_PATH).catch(() => null);
    if (provisioningCanceled(sessionId)) return false;
    const adopted = await prisma.projectSession.updateMany({
      where: {
        id: sessionId,
        sandboxId: sandbox.sandboxId,
        sandboxStatus: "setting-up",
        status: "queued",
      },
      data: {
        sandboxStatus: "ready",
        status: "queued",
        lastError: null,
        diffBaseCommit,
      },
    });
    return adopted.count === 1 && !provisioningCanceled(sessionId);
  };

  const result = await Effect.runPromise(
    resource.pipe(
      Effect.flatMap((sandbox) =>
        Effect.tryPromise({
          try: () => configure(sandbox),
          catch: (error) => error,
        }),
      ),
      Effect.scoped,
      Effect.either,
    ),
  );
  if (Either.isRight(result)) return result.right;
  if (
    !createAttempted ||
    result.left instanceof AuthenticationError ||
    result.left instanceof InvalidArgumentError ||
    result.left instanceof NotEnoughSpaceError ||
    result.left instanceof RateLimitError ||
    result.left instanceof TemplateError ||
    result.left instanceof SandboxNotFoundError ||
    result.left instanceof ServiceBusyError ||
    (result.left instanceof SandboxError &&
      result.left.statusCode !== undefined &&
      result.left.statusCode >= 400 &&
      result.left.statusCode < 500 &&
      result.left.statusCode !== 408)
  ) {
    await prisma.sandboxLease.deleteMany({ where: { id: leaseId, sandboxId: null } });
  }
  if (provisioningCanceled(sessionId)) return false;

  await prisma.projectSession.updateMany({
    where: {
      id: sessionId,
      status: "queued",
      OR: [
        { sandboxId: existing.sandboxId, sandboxStatus: "creating" },
        ...(createdSandboxId
          ? [
              {
                sandboxId: createdSandboxId,
                sandboxStatus: { in: ["cloning", "setting-up", "ready"] },
              },
            ]
          : []),
      ],
    },
    data: {
      sandboxId: createdSandboxId ? "" : undefined,
      sandboxStatus: "error",
      status: "failed",
      lastError: result.left instanceof Error ? result.left.message : "Sandbox creation failed",
    },
  });
  return false;
}

export async function checkSandboxAvailable(
  sandboxId: string,
  { cached = false } = {},
): Promise<boolean> {
  if (!sandboxId) return false;
  if (!cached) return probeSandboxHealth(sandboxId);
  const now = Date.now();
  const existing = healthChecks.get(sandboxId);
  if (existing && existing.expiresAt > now) return existing.result;
  if (healthChecks.size >= 1024) healthChecks.delete(healthChecks.keys().next().value!);
  const entry = { expiresAt: Infinity, result: probeSandboxHealth(sandboxId) };
  healthChecks.set(sandboxId, entry);
  void entry.result.then((available) => {
    entry.expiresAt = Date.now() + (available ? 15_000 : 3_000);
  });
  return entry.result;
}

async function probeSandboxHealth(sandboxId: string): Promise<boolean> {
  try {
    const sandbox = await Sandbox.connect(sandboxId);
    await sandbox.commands.run("pwd", { timeoutMs: 15_000 });
    return true;
  } catch {
    return false;
  }
}

// Preview readiness: E2B's getHost() yields a URL for any port, even when
// nothing listens there — the iframe then shows a dead page. Probe from inside
// the sandbox so /preview and /devserver only hand out URLs that serve.
export async function probePort(
  sandbox: Sandbox,
  port: number,
  timeoutMs = 10_000,
): Promise<{ listening: boolean; httpCode: number }> {
  const out = await runSandbox(
    sandbox,
    `curl -s -o /dev/null -w "%{http_code}" --max-time 5 http://127.0.0.1:${port}/ || true`,
    "/tmp",
    timeoutMs,
  ).catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
  const code = Number((out.stdout || "").trim().slice(-3));
  if (Number.isInteger(code) && code > 0) return { listening: true, httpCode: code };
  return { listening: false, httpCode: 0 };
}

export async function waitForPort(
  sandbox: Sandbox,
  port: number,
  timeoutMs = 25_000,
): Promise<{ listening: boolean; httpCode: number }> {
  const start = Date.now();
  let last = { listening: false, httpCode: 0 };
  for (;;) {
    last = await probePort(sandbox, port);
    if (last.listening || Date.now() - start > timeoutMs) return last;
    await new Promise((r) => setTimeout(r, 2000));
  }
}
