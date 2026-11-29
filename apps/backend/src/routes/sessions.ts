import { Router } from "express";
import { randomUUID } from "node:crypto";
import { prisma } from "../db/prisma.ts";
import { readMessageList } from "../db/message-list.ts";
import { env, WORKSPACE_PATH } from "../config.ts";
import { currentUser, HttpError, ownedSession, routeParam } from "../lib/lib.ts";
import { cancelSandboxProvisioning, checkSandboxAvailable, killSandbox, provisionSandbox } from "../agent/sandbox.ts";
import { activeTurns, stopAgentTurn } from "../agent/chat.ts";
import { getLifecycle, WORKSPACE_LEASE_MS, workspaceLocked, workspaceOperations } from "../lib/lifecycle.ts";
import { readLiveReply } from "../lib/live-reply.ts";
import { snapshotWorkspaceDiff } from "../lib/workspace.ts";

const router = Router();

// A database compare-and-swap also excludes requests handled by another process.
async function lockWorkspace(owner: Awaited<ReturnType<typeof ownedSession>>): Promise<() => Promise<void>> {
  if (
    owner.archivedAt ||
    activeTurns.has(owner.id) ||
    !["idle", "stopped", "failed", "interrupted"].includes(owner.status) ||
    !["ready", "error"].includes(owner.sandboxStatus) ||
    workspaceLocked(owner) ||
    workspaceOperations.has(owner.id)
  ) {
    throw new HttpError(409, "Wait for an idle, unarchived session before replacing the sandbox.");
  }
  const operation = randomUUID();
  workspaceOperations.add(owner.id);
  try {
    const claimed = await prisma.projectSession.updateMany({
      where: {
        id: owner.id,
        updatedAt: owner.updatedAt,
        archivedAt: null,
        OR: [
          { workspaceOperation: null },
          { workspaceOperationAt: { lt: new Date(Date.now() - WORKSPACE_LEASE_MS) } },
        ],
      },
      data: { workspaceOperation: operation, workspaceOperationAt: new Date() },
    });
    if (claimed.count !== 1) throw new HttpError(409, "Session changed. Refresh and retry.");
  } catch (error) {
    workspaceOperations.delete(owner.id);
    throw error;
  }
  return async () => {
    try {
      await prisma.projectSession.updateMany({
        where: { id: owner.id, workspaceOperation: operation },
        data: { workspaceOperation: null, workspaceOperationAt: null },
      });
    } finally {
      workspaceOperations.delete(owner.id);
    }
  };
}

async function createFreshSessionSandbox(owner: Awaited<ReturnType<typeof ownedSession>>) {
  // Reuse normal provisioning/setup without changing the original session on failure.
  const candidate = await prisma.projectSession.create({
    data: {
      projectId: owner.projectId,
      title: "Preparing replacement sandbox",
      archivedAt: new Date(),
      sandboxStatus: "creating",
      status: "queued",
      branch: owner.branch,
    },
  });
  let sandboxId = "";
  try {
    const ready = await provisionSandbox(candidate.id);
    const result = await prisma.projectSession.findUniqueOrThrow({ where: { id: candidate.id } });
    sandboxId = result.sandboxId;
    if (!ready || !sandboxId)
      throw new HttpError(
        503,
        "Fresh sandbox provisioning failed. The previous workspace and recovery data were retained.",
      );
    await prisma.projectSession.delete({ where: { id: candidate.id } });
    return { sandboxId, diffBaseCommit: result.diffBaseCommit };
  } catch (error) {
    if (sandboxId) await killSandbox(sandboxId);
    await prisma.projectSession.delete({ where: { id: candidate.id } }).catch(() => undefined);
    throw error;
  }
}

// Every session the user owns, newest first — powers the /s sidebar.
router.get("/api/sessions", async (req, res) => {
  const session = await currentUser(req);
  const sessions = await prisma.projectSession.findMany({
    where: {
      project: { userId: session.user.id, repo: { not: "main-bot" } },
      archivedAt: null,
    },
    include: { project: { select: { id: true, repo: true } } },
    omit: { toolLog: true, lastDiff: true },
    orderBy: { updatedAt: "desc" },
  });
  return res.json(sessions);
});

router.post("/api/sessions/:id/archive", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  stopAgentTurn(owner.id);
  cancelSandboxProvisioning(owner.id);
  await snapshotWorkspaceDiff(owner.id);
  await killSandbox(owner.sandboxId);
  await prisma.projectSession.update({
    where: { id: owner.id },
    data: { archivedAt: new Date() },
  });
  return res.json({ ok: true });
});

router.get("/api/sessions/:id/messages", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  const session = await prisma.projectSession.findUniqueOrThrow({
    where: { id: owner.id },
    select: { messageList: true },
  });
  res.set("Cache-Control", "private, no-store");
  return res.json(readMessageList(session.messageList));
});

router.get("/api/sessions/:id", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  // toolLog/lastDiff can be ~100KB each and the UI never reads them here.
  const { toolLog: _toolLog, lastDiff: _lastDiff, ...safe } = owner;
  return res.json({ ...safe, workspacePath: WORKSPACE_PATH });
});

router.get("/api/sessions/:id/status", async (req, res) => {
  let owner = await ownedSession(req, routeParam(req, "id"));
  res.set("Cache-Control", "private, no-store");
  const [sandboxAvailable, transcript, liveReply] = await Promise.all([
    checkSandboxAvailable(owner.sandboxId),
    prisma.projectSession.findUnique({
      where: { id: owner.id },
      select: { messageList: true },
    }),
    owner.status === "running" ? readLiveReply(owner.id) : null,
  ]);
  const activeTurn = activeTurns.get(owner.id);
  if (owner.status === "running" && !activeTurn && !liveReply) {
    // The reply can finish and leave Redis between the status and draft reads.
    const current = await prisma.projectSession.findUnique({
      where: { id: owner.id },
      select: { status: true, lastError: true, plan: true, usage: true },
    });
    if (current) owner = { ...owner, ...current };
  }
  const staleQueued =
    !activeTurn &&
    owner.status === "queued" &&
    owner.sandboxStatus === "ready" &&
    Date.now() - owner.updatedAt.getTime() > 30_000;
  const lifecycle = getLifecycle({
    sandboxStatus: owner.sandboxStatus,
    sandboxAvailable,
    status: staleQueued ? "running" : owner.status,
    activeTurn: Boolean(activeTurn || liveReply),
    turnKind: activeTurn?.kind ?? liveReply?.kind ?? null,
    hasAssistant:
      !!transcript &&
      readMessageList(transcript.messageList).some((message) => message.role === "assistant"),
  });
  let plan: { title: string; status: string }[] = [];
  try {
    const parsed = JSON.parse(owner.plan || "[]") as unknown;
    if (Array.isArray(parsed)) plan = parsed as typeof plan;
  } catch {
    // Keep default empty plan.
  }
  let usage: Record<string, unknown> = {};
  try {
    usage = (JSON.parse(owner.usage || "{}") as Record<string, unknown>) || {};
  } catch {
    // Keep default empty usage.
  }
  return res.json({
    sandboxStatus: owner.sandboxStatus,
    sandboxAvailable,
    sandboxId: owner.sandboxId,
    workspacePath: WORKSPACE_PATH,
    lastError: owner.lastError,
    status: owner.status,
    lifecycle,
    liveReply,
    commands: activeTurn ? [...activeTurn.commands.values()] : [],
    repo: owner.project.repo,
    branch: owner.branch,
    createdAt: owner.createdAt,
    model: owner.model || env.MODEL,
    plan,
    usage,
    devCommand: owner.project.devCommand ?? "",
    devPort: owner.project.devPort ?? 3000,
  });
});

router.post("/api/sessions/:id/reconnect", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  if (owner.archivedAt) {
    return res.status(409).json({ error: "Archived sessions cannot be reconnected." });
  }
  if (
    activeTurns.has(owner.id) ||
    (owner.status === "running" && (await readLiveReply(owner.id)))
  ) {
    return res.status(409).json({
      code: "agent_busy",
      error: "Stop the active agent turn before reconnecting the sandbox.",
    });
  }
  const sandboxAvailable = await checkSandboxAvailable(owner.sandboxId);
  if (sandboxAvailable && owner.sandboxStatus === "ready") {
    await prisma.projectSession.update({
      where: { id: owner.id },
      data: { sandboxStatus: "ready" },
    });
    return res.json({
      sandboxStatus: "ready",
      reattached: true,
    });
  }

  if (req.body?.confirmReplace !== true) {
    return res.status(409).json({
      code: "sandbox_reconnect_dirty",
      error: "A fresh sandbox will start from a clean checkout. Review or download any saved diff before replacing the sandbox.",
      patch: owner.lastDiff?.trim() ? { available: true, capturedAt: owner.lastDiffAt } : null,
    });
  }

  const interrupted =
    owner.status === "running" ||
    (owner.status === "queued" &&
      owner.sandboxStatus === "ready" &&
      Date.now() - owner.updatedAt.getTime() > 30_000);
  const unlock = await lockWorkspace(interrupted ? { ...owner, status: "interrupted" } : owner);
  let replacementId = "";
  let adopted = false;
  try {
    await snapshotWorkspaceDiff(owner.id);
    const fresh = await createFreshSessionSandbox(owner);
    replacementId = fresh.sandboxId;
    await prisma.projectSession.update({
      where: { id: owner.id },
      data: {
        sandboxId: replacementId,
        sandboxStatus: "ready",
        status: "idle",
        diffBaseCommit: fresh.diffBaseCommit,
        lastDiffFromReplacedSandbox: true,
        lastError: null,
      },
    });
    adopted = true;
    await killSandbox(owner.sandboxId);
    return res.json({ sandboxStatus: "ready", replaced: true });
  } finally {
    if (replacementId && !adopted) await killSandbox(replacementId);
    await unlock();
  }
});

router.delete("/api/sessions/:id", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  stopAgentTurn(owner.id);
  cancelSandboxProvisioning(owner.id);
  await killSandbox(owner.sandboxId);
  await prisma.projectSession.delete({ where: { id: owner.id } });
  return res.json({ ok: true });
});

router.post("/api/sessions/:id/kill", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  stopAgentTurn(owner.id);
  cancelSandboxProvisioning(owner.id);
  await snapshotWorkspaceDiff(owner.id);
  await killSandbox(owner.sandboxId);
  await prisma.projectSession.update({
    where: { id: owner.id },
    data: {
      sandboxId: "",
      sandboxStatus: "error",
      status: "stopped",
      lastError: "Sandbox killed by user. Reconnect to start a new one.",
    },
  });
  return res.json({ ok: true });
});

export default router;
