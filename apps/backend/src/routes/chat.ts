import { Router } from "express";
import { prisma } from "../db/prisma.js";
import {
  failAgentTurn,
  claimAgentTurn,
  pipeAgentUIMessageStream,
  persistFinishedTurn,
  recordCommandActivity,
  releaseAgentTurn,
  startAgentTurn,
  stopAgentTurn,
} from "../chat.js";
import {
  ensureSkillsIgnored,
  hasUnrestoredWorkspace,
  readWorkspaceHead,
} from "../workspace.js";
import { LIMITS, MODEL, WORKSPACE_PATH } from "../config.js";
import { currentUser, ownedSession, routeParam } from "../http.js";
import { loadToolLog, parseSkillsBlock, streamAgent } from "../agent.js";
import { connectSandboxTools } from "../tools.js";
import { projectEnvVars } from "../sanitize.js";
import { answerQuestionnaire } from "../questionnaire.js";
import z from "zod";

const router = Router();

router.post("/api/sessions/:id/chat", async (req, res) => {
  const session = await currentUser(req);
  const { id } = req.params;

  const reqSchema = z.object({
    prompt: z.string().max(LIMITS.messageChars),
    questionAnswer: z
      .object({
        messageId: z.string(),
      })
      .optional(),
  });
  const parsed = reqSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error);
  const { prompt, questionAnswer } = parsed.data;

  const session = await prisma.projectSession.findFirst({
    where: { id, project: { userId: session.user.id } },
    include: { project: true },
  });
  if (!session) return res.status(404).json({ error: "Session Not Found" });
  if (session.archivedAt) {
    return res
      .status(409)
      .json({ error: "Archived sessions cannot run new agent turns." });
  }

  // dont understood this part, we want the session to store the queued message too that will run after the current turn automatically (future)
  const staleQueued =
    session.status === "queued" && // this will only mean the session has some queud prompt form my knowledge
    session.sandboxStatus === "ready" &&
    Date.now() - session.updatedAt.getTime() > 30_000;
  if (
    !session.sandboxId ||
    session.sandboxStatus !== "ready" ||
    (session.status === "queued" && !staleQueued)
  ) {
    return res.status(409).json({
      code: "sandbox_not_ready",
      error: "The workspace is not ready for another agent turn yet.",
    });
  }

  // nice ux : applause
  const controller = claimAgentTurn(session.id, "chat");
  if (!controller) {
    return res.status(409).json({
      code: "agent_busy",
      error:
        "An agent turn is already running, possibly in another tab. Stop it first.",
    });
  }

  try {
    let modelHistory = await loadToolLog(session.id);
    if (questionAnswer) {
      const latest = await prisma.message.findFirst({
        where: { sessionId: session.id },
        orderBy: { createdAt: "desc" },
      });
      const answered =
        latest &&
        latest.id === questionAnswer.messageId &&
        latest.role === "assistant"
          ? answerQuestionnaire(latest.content, modelHistory, prompt)
          : null;
      if (!answered) {
        return res.status(409).json({
          error: "This questionnaire is no longer waiting for an answer.",
        });
      }
      modelHistory = answered.modelHistory;
      await prisma.$transaction([
        prisma.message.update({
          where: { id: latest!.id },
          data: { content: answered.content },
        }),
        prisma.projectSession.update({
          where: { id: session.id },
          data: { toolLog: JSON.stringify(modelHistory) },
        }),
      ]);
    } else {
      modelHistory.push({ role: "user", content: prompt });
      await prisma.message.create({
        data: { sessionId: session.id, role: "user", content: prompt },
      });
    }
    // Persist the user's message and mark the turn running before any network
    // work, so a hung sandbox connect can't swallow the prompt.
    await prisma.projectSession.update({
      where: { id: session.id },
      data: {
        status: "running",
        lastError: hasUnrestoredWorkspace(session.lastError)
          ? session.lastError
          : null,
      },
    });

    const secrets = Object.values(projectEnvVars(session.project.envVars));
    const connected = await connectSandboxTools(
      session.sandboxId,
      session.workspacePath || WORKSPACE_PATH,
      secrets,
    );
    if (!connected) {
      const error =
        "Workspace sandbox is unavailable. Reconnect the sandbox, then retry.";
      await prisma.projectSession.update({
        where: { id: session.id },
        data: { status: "failed", sandboxStatus: "error", lastError: error },
      });
      return res.status(503).json({ error });
    }
    const { tools, projectInstructions, sandbox } = connected;
    controller.signal.throwIfAborted();
    if (!session.diffBaseCommit && !hasUnrestoredWorkspace(session.lastError)) {
      const diffBaseCommit = await readWorkspaceHead(
        sandbox,
        session.workspacePath || WORKSPACE_PATH,
      ).catch(() => null);
      if (diffBaseCommit) {
        await prisma.projectSession.updateMany({
          where: {
            id: session.id,
            sandboxId: session.sandboxId,
            diffBaseCommit: null,
          },
          data: { diffBaseCommit },
        });
      }
    }
    const selectedSkills = questionAnswer ? [] : parseSkillsBlock(prompt);
    if (selectedSkills.length > 0) {
      // Keep skills.sh files out of version control from the moment the
      // agent starts installing them.
      await ensureSkillsIgnored(
        sandbox,
        session.workspacePath || WORKSPACE_PATH,
      ).catch(() => undefined);
    }

    // Model history comes from toolLog (user/assistant/tool messages, including
    // prior tool calls so the agent keeps working state across turns). The
    // Message table is only the plain-text timeline for the UI.
    const { result } = streamAgent(
      session.id,
      {
        workspacePath: session.workspacePath || WORKSPACE_PATH,
        repo: session.project.repo,
        branch: session.branch,
        modelHistory,
        tools,
        projectInstructions,
        skills: selectedSkills,
      },
      { controller, kind: "chat" },
    );
    let latestPlan: string | null = null;

    await pipeAgentUIMessageStream(
      result,
      res,
      async ({ messages, text, visibleText, usage }) => {
        if (!visibleText.trim())
          throw new Error(
            "The agent finished without an assistant response. Retry the task.",
          );
        await persistFinishedTurn(session.id, {
          replyText: text,
          modelHistory,
          toolMessages: messages,
          planJson: latestPlan,
          usage,
          secrets,
        });
      },
      (planJson) => {
        latestPlan = planJson;
      },
      async (error) => {
        await failAgentTurn(
          session.id,
          error,
          controller.signal,
          session.lastError,
        );
      },
      secrets,
      recordCommandActivity(session.id, controller),
    );
    return;
  } catch (error) {
    const message = await failAgentTurn(
      session.id,
      error,
      controller.signal,
      session.lastError,
    );
    if (!res.headersSent) {
      return res
        .status(controller.signal.aborted ? 409 : 500)
        .json({ error: message });
    }
    if (!res.writableEnded) res.end();
    return;
  } finally {
    releaseAgentTurn(session.id, controller);
  }
});

router.post("/api/sessions/:id/stop", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  const stopped = stopAgentTurn(owner.id);
  // if (stopped) {
  //   await snapshotWorkspaceDiff(owner.id).catch(() => undefined);
  //   await prisma.projectSession.update({
  //     where: { id: owner.id },
  //     data: {
  //       status: "stopped",
  //       lastError: withContinuityWarning(owner.lastError, "The agent run was stopped."),
  //     },
  //   });
  // }
  return res.json({ ok: true, stopped });
});

export default router;
