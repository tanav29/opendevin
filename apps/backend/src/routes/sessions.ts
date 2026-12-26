import { Router, type Response } from "express";
import { randomUUID } from "node:crypto";
import { prisma } from "../db/prisma.ts";
import { listSessions } from "../db/session-pages.ts";
import { readMessageList } from "../db/message-list.ts";
import { env, WORKSPACE_PATH } from "../config.ts";
import { currentUser, HttpError, ownedSession, routeParam } from "../lib/lib.ts";
import {
  cancelSandboxProvisioning,
  checkSandboxAvailable,
  failStaleProvisioning,
  killSandbox,
  provisionSandbox,
  stopSessionSandboxes,
} from "../agent/sandbox.ts";
import { createSessionWithSandbox } from "../agent/sandbox-quota.ts";
import { activeTurns, stopAgentTurn } from "../agent/turn.ts";
import {
  getLifecycle,
  WORKSPACE_LEASE_MS,
  workspaceLocked,
  workspaceOperations,
} from "../lib/lifecycle.ts";
import { readLiveReply, requestLiveStop } from "../lib/live-reply.ts";
import { snapshotWorkspaceDiff } from "../lib/workspace.ts";

const router = Router();
const REPLACEMENT_SANDBOX_ARCHIVED_AT = new Date(0);

// A database compare-and-swap also excludes requests handled by another process.
async function lockWorkspace(
  owner: Awaited<ReturnType<typeof ownedSession>>,
): Promise<() => Promise<void>> {
  if (workspaceLocked(owner) || workspaceOperations.has(owner.id)) {
    throw new HttpError(409, "Wait for the current sandbox operation to finish.");
  }
  const operation = randomUUID();
  workspaceOperations.add(owner.id);
  try {
    const claimed = await prisma.projectSession.updateMany({
      where: {
        id: owner.id,
        updatedAt: owner.updatedAt,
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

async function stopSandboxForSession(
  owner: Awaited<ReturnType<typeof ownedSession>>,
  action: "stop" | "archive" | "delete",
) {
  const unlock = await lockWorkspace(owner);
  try {
    const { sandboxId } = await prisma.projectSession.update({
      where: { id: owner.id },
      data: {
        sandboxStatus: "error",
        status: "stopped",
        lastError: "Sandbox stopped. Reconnect to start a new one.",
      },
      select: { sandboxId: true },
    });
    cancelSandboxProvisioning(owner.id);
    if (!stopAgentTurn(owner.id) && owner.status === "running") {
      await requestLiveStop(owner.id).catch(() => undefined);
    }
    if (action !== "delete" && owner.sandboxStatus === "ready")
      await snapshotWorkspaceDiff(owner.id);
    await stopSessionSandboxes(owner.id, sandboxId);
    if (action === "delete") {
      await prisma.projectSession.delete({ where: { id: owner.id } });
    } else {
      await prisma.projectSession.update({
        where: { id: owner.id },
        data: {
          sandboxId: "",
          status: "stopped",
          sandboxStatus: "error",
          archivedAt: action === "archive" ? new Date() : undefined,
        },
      });
    }
  } finally {
    await unlock();
  }
}

// Inbox and archive are paginated independently, newest activity first.
router.get("/api/sessions", async (req, res) => {
  const session = await currentUser(req);
  const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
  return res.json(
    await listSessions(
      {
        project: { userId: session.user.id, repo: { not: "main-bot" } },
        archivedAt: req.query.archived === "true" ? { gt: REPLACEMENT_SANDBOX_ARCHIVED_AT } : null,
        ...(search
          ? {
              OR: [
                { title: { contains: search, mode: "insensitive" } },
                { project: { repo: { contains: search, mode: "insensitive" } } },
                { branch: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      req.query.before,
    ),
  );
});

router.post("/api/sessions/:id/archive", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  await stopSandboxForSession(owner, "archive");
  return res.json({ ok: true });
});

router.get("/api/sessions/:id/messages", async (req, res) => {
  const { user } = await currentUser(req);
  const id = routeParam(req, "id");
  const before = req.query.before;
  if (before !== undefined && (typeof before !== "string" || !/^\d{1,10}$/.test(before))) {
    throw new HttpError(400, "Invalid message cursor.");
  }
  const session = await prisma.projectSession.findFirst({
    where: { id, project: { userId: user.id } },
    select: { messageVersion: true, messageList: true },
  });
  if (!session) throw new HttpError(404, "Session not found");
  const messages = readMessageList(session.messageList);
  // Appends and questionnaire edits preserve the array positions of older messages.
  const end = before === undefined ? messages.length : Math.min(Number(before), messages.length);
  const start = Math.max(0, end - 40);
  res.set("Cache-Control", "private, no-store");
  return res.json({
    items: messages.slice(start, end),
    nextCursor: start > 0 ? String(start) : null,
    version: session.messageVersion,
  });
});

router.get("/api/sessions/:id", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  // toolLog/lastDiff can be ~100KB each and the UI never reads them here.
  const { toolLog: _toolLog, lastDiff: _lastDiff, ...safe } = owner;
  return res.json({ ...safe, workspacePath: WORKSPACE_PATH });
});

async function readSessionStatus(id: string, userId: string) {
  const query = () =>
    prisma.projectSession.findFirst({
      where: { id, project: { userId } },
      select: {
        id: true,
        sandboxId: true,
        sandboxStatus: true,
        status: true,
        updatedAt: true,
        branch: true,
        createdAt: true,
        model: true,
        plan: true,
        usage: true,
        lastError: true,
        hasAssistant: true,
        messageVersion: true,
        project: { select: { repo: true, devCommand: true, devPort: true } },
      },
    });
  let owner = await query();
  if (!owner) throw new HttpError(404, "Session not found");
  if (await failStaleProvisioning(owner)) {
    owner = await query();
    if (!owner) throw new HttpError(404, "Session not found");
  }
  const sandboxId = owner.sandboxId;
  let [sandboxAvailable, liveReply] = await Promise.all([
    checkSandboxAvailable(sandboxId, { cached: true }),
    owner.status === "running" ? readLiveReply(owner.id) : null,
  ]);
  const activeTurn = activeTurns.get(owner.id);
  if (owner.status === "running" && !activeTurn && !liveReply) {
    // A completed turn can remove its live reply between the two reads.
    const current = await query();
    if (!current) throw new HttpError(404, "Session not found");
    owner = current;
    if (owner.sandboxId !== sandboxId)
      sandboxAvailable = await checkSandboxAvailable(owner.sandboxId, { cached: true });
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
    hasAssistant: owner.hasAssistant,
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
  return {
    sandboxStatus: owner.sandboxStatus,
    sandboxAvailable,
    sandboxId: owner.sandboxId,
    workspacePath: WORKSPACE_PATH,
    lastError: owner.lastError,
    status: owner.status,
    lifecycle,
    liveReply,
    messageVersion: owner.messageVersion,
    commands: activeTurn ? [...activeTurn.commands.values()] : [],
    repo: owner.project.repo,
    branch: owner.branch,
    createdAt: owner.createdAt,
    model: owner.model || env.MODEL,
    plan,
    usage,
    devCommand: owner.project.devCommand ?? "",
    devPort: owner.project.devPort ?? 3000,
  };
}

router.get("/api/sessions/:id/status", async (req, res) => {
  const { user } = await currentUser(req);
  res.set("Cache-Control", "private, no-store");
  return res.json(await readSessionStatus(routeParam(req, "id"), user.id));
});

const subscriptions = new Map<string, Map<Response, string>>();

router.get("/api/sessions/:id/events", async (req, res) => {
  const { user } = await currentUser(req);
  const id = routeParam(req, "id");
  const initial = JSON.stringify(await readSessionStatus(id, user.id));
  if (res.destroyed) return;
  const key = JSON.stringify([user.id, id]);
  const existing = subscriptions.get(key);
  const clients = existing ?? new Map<Response, string>();
  if (!existing) subscriptions.set(key, clients);
  clients.set(res, initial);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "private, no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(`retry: 3000\ndata: ${initial}\n\n`);
  res.on("close", () => {
    clients.delete(res);
    if (!clients.size) subscriptions.delete(key);
  });
  if (existing) return;

  // Share samples across tabs while still observing Redis-backed turns on other replicas.
  let lastHeartbeat = Date.now();
  async function sample() {
    if (!clients.size) return;
    try {
      const status = await readSessionStatus(id, user.id);
      const next = JSON.stringify(status);
      const heartbeat = Date.now() - lastHeartbeat >= 15_000;
      for (const [client, previous] of clients) {
        if (client.writableNeedDrain) {
          client.end();
        } else if (next !== previous) {
          client.write(`data: ${next}\n\n`);
          clients.set(client, next);
        } else if (heartbeat) {
          client.write(": heartbeat\n\n");
        }
      }
      if (heartbeat) lastHeartbeat = Date.now();
      if (clients.size) {
        const busy = status.lifecycle.activeTurn || status.lifecycle.agent === "queued";
        setTimeout(sample, busy ? 1000 : 5000).unref();
      }
    } catch {
      for (const client of clients.keys()) client.end();
    }
  }
  setTimeout(sample, 1000).unref();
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
    return res.json({
      sandboxStatus: "ready",
      reattached: true,
    });
  }

  if (req.body?.confirmReplace !== true) {
    return res.status(409).json({
      code: "sandbox_reconnect_dirty",
      error:
        "A fresh sandbox will start from a clean checkout. Review or download any saved diff before replacing the sandbox.",
      patch: owner.lastDiff?.trim() ? { available: true, capturedAt: owner.lastDiffAt } : null,
    });
  }

  const interrupted =
    owner.status === "running" ||
    (owner.status === "queued" &&
      owner.sandboxStatus === "ready" &&
      Date.now() - owner.updatedAt.getTime() > 30_000);
  if (
    (!interrupted && !["idle", "stopped", "failed", "interrupted"].includes(owner.status)) ||
    !["ready", "error"].includes(owner.sandboxStatus)
  ) {
    throw new HttpError(409, "Wait for the session to be idle before replacing its sandbox.");
  }
  const unlock = await lockWorkspace(owner);
  let candidateId: string | undefined;
  try {
    await snapshotWorkspaceDiff(owner.id);
    const { session: candidate, leaseId } = await createSessionWithSandbox(owner.project.userId, {
      projectId: owner.projectId,
      title: owner.title,
      archivedAt: REPLACEMENT_SANDBOX_ARCHIVED_AT,
      sandboxStatus: "creating",
      status: "queued",
      branch: owner.branch,
      workspaceOperation: "replacement-provisioning",
      workspaceOperationAt: new Date(),
    });
    candidateId = candidate.id;
    const ready = await provisionSandbox(candidate.id, leaseId);
    const fresh = await prisma.projectSession.findUniqueOrThrow({ where: { id: candidate.id } });
    if (!ready || !fresh.sandboxId) {
      throw new HttpError(503, "Fresh sandbox provisioning failed. Try reconnecting again.");
    }
    await prisma.$transaction(async (db) => {
      await db.projectSession.update({
        where: { id: owner.id },
        data: {
          sandboxId: fresh.sandboxId,
          sandboxStatus: "ready",
          status: "idle",
          diffBaseCommit: fresh.diffBaseCommit,
          lastDiffFromReplacedSandbox: true,
          lastError: null,
        },
      });
      await db.sandboxLease.update({ where: { id: leaseId }, data: { sessionId: owner.id } });
      await db.projectSession.delete({ where: { id: candidate.id } });
    });
    candidateId = undefined;
    await killSandbox(owner.sandboxId);
    return res.json({ sandboxStatus: "ready", replaced: true });
  } finally {
    try {
      if (candidateId) {
        await stopSessionSandboxes(candidateId, "").catch((error) =>
          console.error("Replacement cleanup failed", error),
        );
        await prisma.projectSession.deleteMany({ where: { id: candidateId } });
      }
    } finally {
      await unlock();
    }
  }
});

router.delete("/api/sessions/:id", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  await stopSandboxForSession(owner, "delete");
  return res.json({ ok: true });
});

router.post("/api/sessions/:id/kill", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  await stopSandboxForSession(owner, "stop");
  return res.json({ ok: true });
});

export default router;
