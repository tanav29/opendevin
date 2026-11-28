import { pipeline } from "node:stream/promises";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { Router } from "express";
import { prisma } from "../db/prisma.ts";
import {
  failAgentTurn,
  checkAgentModel,
  claimAgentTurn,
  releaseAgentTurn,
  runAgentTurn,
  stopAgentTurn,
} from "../agent/chat.ts";
import {
  ensureSkillsIgnored,
  readWorkspaceHead,
} from "../lib/workspace.ts";
import { env, LIMITS, WORKSPACE_PATH } from "../config.ts";
import {
  ownedSession,
  routeParam,
  scheduleBackgroundTask,
} from "../lib/lib.ts";
import { loadToolLog, parseSkillsBlock } from "../agent/agent.ts";
import { connectSandboxTools } from "../agent/tools.ts";
import { projectEnvVars } from "../lib/sanitize.ts";
import { answerQuestionnaire } from "../lib/questionnaire.ts";
import {
  openLiveReply,
  requestLiveStop,
  type LiveReplyWriter,
} from "../lib/live-reply.ts";
import z from "zod";

const router = Router();

const chatRequestSchema = z.object({
  message: z.string().trim().min(1).max(LIMITS.messageChars),
  questionAnswer: z
    .object({
      messageId: z.string().min(1),
    })
    .optional(),
});

router.post("/api/sessions/:id/chat", async (req, res) => {
  const session = await ownedSession(req, routeParam(req, "id"));

  const parsed = chatRequestSchema.safeParse({
    ...req.body,
    message: req.body?.message ?? req.body?.prompt,
  });
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.code === "too_big")) {
      return res.status(413).json({
        error: `Message is too long: max ${LIMITS.messageChars.toLocaleString()} characters.`,
      });
    }
    const invalidMessage = parsed.error.issues.some(
      (issue) => issue.path[0] === "message",
    );
    return res.status(400).json({
      error: invalidMessage
        ? "A message is required."
        : "A questionnaire message ID is required.",
    });
  }
  const { message: prompt, questionAnswer } = parsed.data;
  if (session.archivedAt) {
    return res
      .status(409)
      .json({ error: "Archived sessions cannot run new agent turns." });
  }

  const staleQueued =
    session.status === "queued" &&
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

  const modelId = session.model || env.MODEL;
  const modelError = await checkAgentModel(session.id, modelId);
  if (modelError) {
    return res.status(503).json({ error: modelError });
  }
  const controller = claimAgentTurn(session.id, "chat");
  if (!controller) {
    return res.status(409).json({
      code: "agent_busy",
      error:
        "An agent turn is already running, possibly in another tab. Stop it first.",
    });
  }

  let liveReply: LiveReplyWriter | null = null;
  const turnSettled = Promise.withResolvers<void>();
  const failTurn = (error: unknown) =>
    failAgentTurn(session.id, error, controller.signal);
  try {
    scheduleBackgroundTask(turnSettled.promise);
    const reply = await openLiveReply(session.id, "chat", controller);
    if (!reply) {
      return res.status(409).json({
        code: "agent_busy",
        error: "An agent turn is already running in this session.",
      });
    }
    liveReply = reply;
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
      if (!answered.modelHistory)
        return res.status(400).json({ error: answered.error });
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
        model: modelId,
        lastError: null,
      },
    });

    const secrets = Object.values(projectEnvVars(session.project.envVars));
    const connected = await connectSandboxTools(session.sandboxId, secrets);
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
    if (!session.diffBaseCommit) {
      const diffBaseCommit = await readWorkspaceHead(
        sandbox,
        WORKSPACE_PATH,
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
      await ensureSkillsIgnored(sandbox, WORKSPACE_PATH).catch(() => undefined);
    }

    const agentSettled = Promise.withResolvers<void>();
    const stream = createUIMessageStream({
      generateId: () => reply.id,
      execute: async ({ writer }) => {
        try {
          const id = crypto.randomUUID();
          writer.write({ type: "start" });
          writer.write({ type: "text-start", id });
          await runAgentTurn(
            {
              repo: session.project.repo,
              branch: session.branch,
              modelHistory,
              tools,
              projectInstructions,
              skills: selectedSkills,
            },
            { sessionId: session.id, controller, reply, secrets },
            (delta) => writer.write({ type: "text-delta", id, delta }),
            (activity) =>
              writer.write({
                type: "data-tool-activity",
                id: activity.id,
                data: activity,
              }),
            (plan) => writer.write({ type: "data-plan", id: "plan", data: plan }),
          );
          writer.write({ type: "text-end", id });
          writer.write({ type: "finish" });
        } catch (error) {
          await failTurn(error);
          throw error;
        } finally {
          agentSettled.resolve();
        }
      },
      onError: (error) =>
        error instanceof Error ? error.message : "The agent run failed.",
    });
    const response = createUIMessageStreamResponse({ stream });
    try {
      res.writeHead(response.status, Object.fromEntries(response.headers));
      await pipeline(response.body!, res);
    } catch (error) {
      if (!res.destroyed) throw error;
    } finally {
      // Keep the turn reserved until persistence finishes after a disconnect.
      await agentSettled.promise;
    }
  } catch (error) {
    const message = await failTurn(error);
    if (!res.headersSent) {
      return res
        .status(controller.signal.aborted ? 409 : 500)
        .json({ error: message });
    }
    if (!res.writableEnded) res.end();
  } finally {
    await liveReply?.close();
    releaseAgentTurn(session.id, controller);
    turnSettled.resolve();
  }
});

router.post("/api/sessions/:id/stop", async (req, res) => {
  const owner = await ownedSession(req, routeParam(req, "id"));
  const stopped =
    stopAgentTurn(owner.id) ||
    (owner.status === "running" && (await requestLiveStop(owner.id)));
  return res.json({ ok: true, stopped });
});

export default router;
