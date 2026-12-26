import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Router } from "express";
import { listSessions } from "../db/session-pages.ts";
import { prisma } from "../db/prisma.ts";
import { chatMessage } from "../db/message-list.ts";
import { randomUUID } from "node:crypto";
import { runInitialTurn } from "../agent/chat.ts";
import { stopAgentTurn } from "../agent/turn.ts";
import { env, LIMITS } from "../config.ts";
import { githubRepoPath, githubRequest, githubTokenForUser } from "../lib/github.ts";
import {
  currentUser,
  HttpError,
  ownedProject,
  routeParam,
  scheduleBackgroundTask,
} from "../lib/lib.ts";
import { workspaceLocked } from "../lib/lifecycle.ts";
import { isRepoUrl, parseGitHubRepo, sanitizeBranch } from "../lib/sanitize.ts";
import { cancelSandboxProvisioning, killSandbox, provisionSandbox } from "../agent/sandbox.ts";
import { createSessionWithSandbox } from "../agent/sandbox-quota.ts";
import { lockAccount } from "../lib/plans.ts";
import { requestLiveStop } from "../lib/live-reply.ts";
import { redactToolOutput } from "../agent/tools.ts";

const router = Router();
const execFileAsync = promisify(execFile);

router.get("/api/projects", async (req, res) => {
  const session = await currentUser(req);
  const projects = await prisma.project.findMany({
    where: { userId: session.user.id, repo: { not: "main-bot" } },
    include: { _count: { select: { sessions: { where: { archivedAt: null } } } } },
    orderBy: { updatedAt: "desc" },
  });
  return res.json(projects);
});

router.get("/api/projects/:id", async (req, res) => {
  const { project } = await ownedProject(req, routeParam(req, "id"));
  return res.json(project);
});

router.post("/api/projects", async (req, res) => {
  const session = await currentUser(req);
  const { repo } = (req.body ?? {}) as { repo?: string };
  if (repo !== undefined && typeof repo !== "string") {
    return res.status(400).json({ error: "Repository must be a string" });
  }
  const project = await prisma.project.create({
    data: { repo: repo?.trim() ?? "", userId: session.user.id },
  });
  return res.status(201).json(project);
});

router.put("/api/projects/:id", async (req, res) => {
  const { project } = await ownedProject(req, routeParam(req, "id"));
  const { setupScript, devCommand, devPort, envVars } = (req.body ?? {}) as {
    setupScript?: string;
    devCommand?: string;
    devPort?: number;
    envVars?: Record<string, string>;
  };
  const data: Record<string, unknown> = {};
  if (typeof setupScript === "string")
    data.setupScript = setupScript.slice(0, LIMITS.setupScriptChars);
  if (typeof devCommand === "string") data.devCommand = devCommand.slice(0, 500);
  if (typeof devPort === "number" && Number.isInteger(devPort) && devPort >= 1 && devPort <= 65535)
    data.devPort = devPort;
  if (envVars && typeof envVars === "object" && !Array.isArray(envVars)) {
    const cleanEnvVars = Object.fromEntries(
      Object.entries(envVars)
        .map(([key, value]) => [key.trim().slice(0, 100), String(value).slice(0, 2000)] as const)
        .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
        .slice(0, 50),
    );
    data.envVars = JSON.stringify(cleanEnvVars);
  }
  if (Object.keys(data).length === 0) return res.status(400).json({ error: "Nothing to update" });
  return res.json(await prisma.project.update({ where: { id: project.id }, data }));
});

router.delete("/api/projects/:id", async (req, res) => {
  const { project, user } = await ownedProject(req, routeParam(req, "id"));
  const sessions = await prisma.$transaction(async (db) => {
    await lockAccount(db, user.id);
    await db.$queryRaw`SELECT id FROM "ProjectSession" WHERE "projectId" = ${project.id} FOR UPDATE`;
    const existing = await db.projectSession.findMany({
      where: { projectId: project.id },
      select: {
        id: true,
        status: true,
        sandboxId: true,
        workspaceOperation: true,
        workspaceOperationAt: true,
        sandboxLeases: { select: { sandboxId: true } },
      },
    });
    if (existing.some(workspaceLocked))
      throw new HttpError(
        409,
        "Wait for the sandbox operation to finish before deleting this project.",
      );
    await db.sandboxLease.deleteMany({
      where: { session: { projectId: project.id }, claimedAt: null },
    });
    await db.project.deleteMany({ where: { id: project.id } });
    return existing;
  });
  const sandboxIds = new Set<string>();
  const stops = [];
  for (const session of sessions) {
    if (!stopAgentTurn(session.id) && session.status === "running")
      stops.push(requestLiveStop(session.id));
    cancelSandboxProvisioning(session.id);
    if (session.sandboxId) sandboxIds.add(session.sandboxId);
    for (const lease of session.sandboxLeases) {
      if (lease.sandboxId) sandboxIds.add(lease.sandboxId);
    }
  }
  const cleanup = await Promise.allSettled([...stops, ...[...sandboxIds].map(killSandbox)]);
  for (const result of cleanup) {
    if (result.status === "rejected")
      console.error("Deleted project sandbox cleanup failed", result.reason);
  }
  return res.json({ ok: true });
});

router.get("/api/projects/:projectId/sessions", async (req, res) => {
  const { project } = await ownedProject(req, routeParam(req, "projectId"));
  return res.json(
    await listSessions({ projectId: project.id, archivedAt: null }, req.query.before),
  );
});

router.get("/api/projects/:projectId/branches", async (req, res) => {
  const { project, user } = await ownedProject(req, routeParam(req, "projectId"));
  const repo = project.repo?.trim() || "";
  if (!isRepoUrl(repo)) return res.json({ branches: [], defaultBranch: "" });
  try {
    const githubRepo = parseGitHubRepo(repo);
    if (githubRepo) {
      const token = await githubTokenForUser(user.id);
      const path = githubRepoPath(githubRepo);
      const repoResponse = await githubRequest(path, token);
      if (!repoResponse.ok) {
        return res.status(repoResponse.status === 404 ? 404 : 502).json({
          error: `Could not fetch GitHub repository (${repoResponse.status})`,
          branches: [],
          defaultBranch: "",
        });
      }
      const repoData = (await repoResponse.json()) as { default_branch?: string };

      const branches: string[] = [];
      for (let page = 1; ; page += 1) {
        const branchResponse = await githubRequest(
          `${path}/branches?per_page=100&page=${page}`,
          token,
        );
        if (!branchResponse.ok) {
          return res.status(502).json({
            error: `Could not fetch GitHub branches (${branchResponse.status})`,
            branches: [],
            defaultBranch: "",
          });
        }
        const pageBranches = (await branchResponse.json()) as Array<{ name?: string }>;
        branches.push(...pageBranches.flatMap((item) => (item.name ? [item.name] : [])));
        if (pageBranches.length < 100) break;
      }

      return res.json({
        branches,
        defaultBranch: repoData.default_branch || "",
      });
    }

    const { stdout } = await execFileAsync(
      "git",
      ["ls-remote", "--symref", "--", repo, "HEAD", "refs/heads/*"],
      { timeout: 15_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
    );
    const defaultBranch = stdout.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1] ?? "";
    const branches = stdout.split(/\r?\n/).flatMap((line) => {
      const ref = line.split("\t")[1];
      return ref?.startsWith("refs/heads/") ? [ref.slice("refs/heads/".length)] : [];
    });
    return res.json({ branches, defaultBranch });
  } catch (error) {
    const safe = redactToolOutput(String(error)).slice(0, 300);
    console.error("List branches failed", safe);
    return res.status(502).json({
      error: `Could not list repository branches: ${safe}`,
      branches: [],
      defaultBranch: "",
    });
  }
});

router.get("/api/projects/:projectId/issues", async (req, res) => {
  const { project, user } = await ownedProject(req, routeParam(req, "projectId"));
  const githubRepo = parseGitHubRepo(project.repo || "");
  if (!githubRepo) return res.json({ issues: [] });

  const token = await githubTokenForUser(user.id);
  const path = `${githubRepoPath(githubRepo)}/issues?state=open&per_page=100`;
  const response = await githubRequest(path, token).catch(() => null);
  if (!response)
    return res.status(502).json({ error: "Could not fetch GitHub issues", issues: [] });
  if (!response.ok) {
    return res.status(response.status === 404 ? 404 : 502).json({
      error: `Could not fetch GitHub issues (${response.status})`,
      issues: [],
    });
  }
  const items = (await response.json()) as Array<{
    number?: number;
    title?: string;
    html_url?: string;
    pull_request?: unknown;
  }>;
  return res.json({
    issues: items.flatMap((item) =>
      item.number && item.title && item.html_url && !item.pull_request
        ? [{ number: item.number, title: item.title, htmlUrl: item.html_url }]
        : [],
    ),
  });
});

// Provision the workspace and run the opening prompt in the background.
router.post("/api/projects/:projectId/sessions", async (req, res) => {
  const { project, user } = await ownedProject(req, routeParam(req, "projectId"));
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message) return res.status(400).json({ error: "A first message is required" });
  if (message.length > LIMITS.messageChars) {
    return res.status(413).json({
      error: `Message is too long: max ${LIMITS.messageChars.toLocaleString()} characters.`,
    });
  }
  const branch = sanitizeBranch(req.body?.branch);
  if (!branch) return res.status(400).json({ error: "A source branch is required." });
  const settings = await prisma.user.findUnique({
    where: { id: user.id },
    select: { defaultModel: true },
  });

  const id = randomUUID();
  const messages = [chatMessage(id, "user", message)];
  const { session: created, leaseId } = await createSessionWithSandbox(user.id, {
    id,
    projectId: project.id,
    title: message.slice(0, 60),
    status: "queued",
    sandboxId: "",
    sandboxStatus: "creating",
    branch,
    baseBranch: branch,
    model: settings?.defaultModel || env.MODEL,
    toolLog: JSON.stringify([{ role: "user", content: message }]),
    messageList: messages,
    messageVersion: messages.length,
  });

  scheduleBackgroundTask(
    provisionSandbox(created.id, leaseId)
      .then((ready) => (ready ? runInitialTurn(created.id) : undefined))
      .catch((error) => console.error("Sandbox provisioning failed", error)),
  );
  return res.status(201).json({ ...created, messages });
});

export default router;
