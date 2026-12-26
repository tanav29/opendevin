import { Router } from "express";
import { prisma } from "../db/prisma.ts";
import { currentUser, HttpError, routeParam } from "../lib/lib.ts";
import { env } from "../config.ts";
import { githubRequest, githubTokenForUser } from "../lib/github.ts";
import {
  accountPlan,
  MANAGED_MODEL,
  managedModelConfigured,
  managedModelId,
  SANDBOX_LIMITS,
} from "../lib/plans.ts";
import { billingStatus } from "../lib/billing.ts";
import { refreshSandboxLeases } from "../agent/sandbox-quota.ts";
import { killSandbox } from "../agent/sandbox.ts";

const router = Router();
router.get("/api/settings", async (req, res) => {
  const { user } = await currentUser(req);
  const settings = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { defaultModel: true },
  });
  res.json({ defaultModel: settings.defaultModel, systemModel: env.MODEL });
});
router.put("/api/settings", async (req, res) => {
  const { user } = await currentUser(req);
  const model = req.body?.defaultModel;
  if (
    typeof model !== "string" ||
    (model !== "" && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(model)) ||
    model.length > 200
  ) {
    return res
      .status(400)
      .json({ error: "Enter an OpenRouter model ID in provider/model format, or leave it blank." });
  }
  if (model === MANAGED_MODEL) {
    if ((await accountPlan(user.id)) !== "pro")
      throw new HttpError(403, "The managed model requires Pro.");
    if (!managedModelConfigured)
      throw new HttpError(503, "The managed Pro model is awaiting setup.");
  }
  await prisma.user.update({ where: { id: user.id }, data: { defaultModel: model } });
  return res.json({ defaultModel: model });
});
router.get("/api/settings/plan", async (req, res) => {
  const { user } = await currentUser(req);
  await refreshSandboxLeases(user.id);
  const [plan, billing, leases] = await Promise.all([
    accountPlan(user.id),
    billingStatus(user.id),
    prisma.sandboxLease.findMany({
      where: { userId: user.id },
      orderBy: { expiresAt: "desc" },
      select: {
        id: true,
        sandboxId: true,
        session: {
          select: {
            id: true,
            title: true,
            sandboxStatus: true,
            workspaceOperation: true,
            project: { select: { repo: true } },
          },
        },
      },
    }),
  ]);
  res.set("Cache-Control", "private, no-store");
  return res.json({
    plan,
    limits: SANDBOX_LIMITS,
    billing,
    managedModel: {
      available: plan === "pro" && managedModelConfigured,
      name: managedModelConfigured ? managedModelId : null,
      value: MANAGED_MODEL,
    },
    sandboxes: leases.map(({ id, sandboxId, session }) => ({
      id,
      session: session && { id: session.id, title: session.title, project: session.project },
      state:
        session?.sandboxStatus === "error" || !session
          ? "cleanup"
          : session.sandboxStatus === "ready"
            ? "running"
            : "starting",
      canStop: session
        ? session.workspaceOperation !== "replacement-provisioning"
        : Boolean(sandboxId),
    })),
  });
});
router.post("/api/settings/sandboxes/:id/stop", async (req, res) => {
  const { user } = await currentUser(req);
  const lease = await prisma.sandboxLease.findFirst({
    where: { id: routeParam(req, "id"), userId: user.id, sessionId: null },
    select: { sandboxId: true },
  });
  if (!lease?.sandboxId) throw new HttpError(404, "Sandbox not found.");
  await killSandbox(lease.sandboxId);
  return res.json({ ok: true });
});
router.get("/api/settings/usage", async (req, res) => {
  const { user } = await currentUser(req);
  const [projects, sessions] = await Promise.all([
    prisma.project.count({ where: { userId: user.id } }),
    prisma.projectSession.findMany({
      where: { project: { userId: user.id } },
      select: { usage: true },
    }),
  ]);
  let recordedSessions = 0,
    tokens = 0;
  for (const session of sessions) {
    try {
      const usage = JSON.parse(session.usage);
      if (
        typeof usage.totalTokens === "number" &&
        Number.isFinite(usage.totalTokens) &&
        usage.totalTokens >= 0
      ) {
        tokens += usage.totalTokens;
        recordedSessions++;
      }
    } catch {
      /* Invalid usage is unknown, not zero. */
    }
  }
  res.json({
    projects,
    sessions: sessions.length,
    recordedSessions,
    tokens: recordedSessions ? tokens : null,
  });
});
router.get("/api/settings/github", async (req, res) => {
  const { user } = await currentUser(req);
  const token = await githubTokenForUser(user.id);
  if (!token) return res.json({ status: "disconnected" });
  try {
    const response = await githubRequest("/user", token);
    return res.json({
      status: response.ok ? "connected" : response.status === 401 ? "disconnected" : "unknown",
    });
  } catch {
    return res.json({ status: "unknown" });
  }
});
export default router;
