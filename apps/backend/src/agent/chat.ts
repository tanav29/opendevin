import { type ModelMessage, type TextStreamPart, type ToolSet } from "ai";
import {
  chatMessage,
  readMessageList,
  updateMessageList,
} from "../db/message-list.ts";
import { prisma } from "../db/prisma.ts";
import {
  loadToolLog,
  sanitizeToolHistory,
  streamAgent,
  trimToolLog,
} from "./agent.ts";
import { env, LIMITS } from "../config.ts";
import {
  connectSandboxTools,
  planSchema,
  redactToolOutput,
  truncateOutput,
  type AgentPlan,
  SHARED_FILE_PREFIX,
  type SandboxToolset,
} from "./tools.ts";
import { snapshotWorkspaceDiff } from "../lib/workspace.ts";
import {
  questionnaireMarkerJson as markerJson,
  questionnaireSchema,
} from "../lib/questionnaire.ts";
import { projectEnvVars } from "../lib/sanitize.ts";
import { workspaceOperations, type TurnKind } from "../lib/lifecycle.ts";
import {
  openLiveReply,
  type LiveReplyWriter,
  type ToolActivity,
} from "../lib/live-reply.ts";

type ActiveTurn = {
  controller: AbortController;
  kind: TurnKind;
  commands: Map<string, ToolActivity>;
};
export const activeTurns = new Map<string, ActiveTurn>();

function recordCommandActivity(
  sessionId: string,
  controller: AbortController,
  liveReply: LiveReplyWriter,
) {
  return (activity: ToolActivity) => {
    liveReply.recordTool(activity);
    if (activity.name !== "run_command") return;
    const turn = activeTurns.get(sessionId);
    if (turn?.controller !== controller) return;
    turn.commands.set(activity.id, activity);
    if (turn.commands.size > 8)
      turn.commands.delete(turn.commands.keys().next().value!);
  };
}

export function claimAgentTurn(
  sessionId: string,
  kind: TurnKind,
): AbortController | null {
  if (activeTurns.has(sessionId) || workspaceOperations.has(sessionId))
    return null;
  const controller = new AbortController();
  activeTurns.set(sessionId, { controller, kind, commands: new Map() });
  return controller;
}

export type AgentUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};

function escapeMarkerAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function toolArgument(name: string, input: unknown, secrets: string[]): string {
  const record =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const preferredKey: Record<string, string> = {
    list_files: "path",
    read_file: "path",
    run_command: "command",
    write_file: "path",
    edit_file: "path",
    delete_file: "path",
    search: "pattern",
  };
  const batchPaths = Array.isArray(record.files)
    ? record.files.flatMap((file: unknown) =>
        file &&
        typeof file === "object" &&
        "path" in file &&
        typeof file.path === "string"
          ? [file.path]
          : [],
      )
    : [];
  const preferred =
    name === "read_files" ? batchPaths.join(", ") : record[preferredKey[name]];
  const fallback = Object.values(record).find(
    (value) => typeof value === "string",
  );
  const value =
    typeof preferred === "string"
      ? preferred
      : typeof fallback === "string"
        ? fallback
        : "";
  const compact = redactToolOutput(value, secrets).replace(/\s+/g, " ").trim();
  return compact.length > 180 ? `${compact.slice(0, 177)}…` : compact;
}

function activityMarker(name: string, argument: string, id?: string) {
  const idAttribute = id ? ` data-tool-id="${id}"` : "";
  return `\n\n<details data-tool="call" data-arg="${escapeMarkerAttribute(argument)}"${idAttribute}><summary>${name}</summary>\n\n`;
}

function fileMarker(payloadJson: string): string {
  return `\n\n<div data-file='${markerJson(JSON.parse(payloadJson))}'>\n\n</div>\n\n`;
}

function toolDetailsMarker(details: { failed: boolean; output: string }) {
  const payload = markerJson(details.output);
  return `\n${details.failed ? '<div data-tool-status="failed"></div>\n' : ""}<div data-tool-output='${payload}'></div>\n\n</details>\n\n`;
}

function toolDetails(
  name: string,
  partType: string,
  output: unknown,
  secrets: string[],
) {
  if (partType === "tool-error")
    return { failed: true, output: "Tool invocation failed." };
  const raw =
    typeof output === "string"
      ? output
      : output == null
        ? ""
        : (JSON.stringify(output, null, 2) ?? "");
  const failed =
    name === "run_command" &&
    /^exit=(-?\d+)/.test(raw) &&
    Number(raw.match(/^exit=(-?\d+)/)?.[1]) !== 0;
  return {
    failed,
    output:
      truncateOutput(redactToolOutput(raw, secrets), LIMITS.toolStdoutChars) ||
      "No output.",
  };
}

function suggestionsMarker(output: unknown, secrets: string[] = []): string {
  try {
    const value: unknown =
      typeof output === "string" ? JSON.parse(output) : output;
    if (
      !value ||
      typeof value !== "object" ||
      !("suggestions" in value) ||
      !Array.isArray(value.suggestions)
    )
      return "";
    const suggestions = [
      ...new Set(
        value.suggestions.filter(
          (suggestion: unknown): suggestion is string =>
            typeof suggestion === "string" && suggestion.trim().length > 0,
        ),
      ),
    ];
    const payload = markerJson(
      suggestions.map((suggestion) => redactToolOutput(suggestion, secrets)),
    );
    return `\n\n<div data-suggestions='${payload}'>\n\n</div>\n\n`;
  } catch {
    return "";
  }
}

// Convert SDK events to the chat's text and tool markers.
async function drainAgentStream(
  result: {
    fullStream: AsyncIterable<TextStreamPart<ToolSet>>;
    response: Promise<{ messages: ModelMessage[] }>;
    totalUsage?: Promise<AgentUsage | undefined>;
  },
  sink: (chunk: string) => void,
  secrets: string[],
  onTool: (activity: ToolActivity) => void,
  onPlan?: (plan: AgentPlan) => void,
): Promise<{
  messages: ModelMessage[];
  text: string;
  visibleText: string;
  usage: AgentUsage | undefined;
  planJson: string | null;
}> {
  let visibleText = "";
  let planJson: string | null = null;
  const text: string[] = [];
  const calls = new Map<string, { index: number; activity: ToolActivity }>();
  const write = (chunk: string) => {
    text.push(chunk);
    sink(chunk);
  };
  for await (const p of result.fullStream) {
    if (p.type === "text-delta") {
      visibleText += p.text;
      write(p.text);
    } else if (p.type === "tool-call") {
      const name = p.toolName;
      if (name === "updatePlan") continue;
      if (name !== "ask_user" && name !== "shareFile") {
        const activity: ToolActivity = {
          id: crypto.randomUUID(),
          name,
          argument: toolArgument(name, p.input, secrets),
          state: "running",
        };
        // Keep each saved result beside its call even when tools finish out of order.
        calls.set(p.toolCallId, { index: text.length, activity });
        text.push(activityMarker(name, activity.argument));
        sink(
          activityMarker(name, activity.argument, activity.id) +
            "</details>\n\n",
        );
        onTool(activity);
        continue;
      }
      if (name === "ask_user") {
        const parsed = questionnaireSchema.safeParse(p.input);
        const marker = parsed.success
          ? `\n\n<div data-question='${markerJson({ ...parsed.data, toolCallId: p.toolCallId })}'>\n\n</div>\n\n`
          : "";
        visibleText += marker;
        write(marker);
      }
    } else if (p.type === "tool-result" || p.type === "tool-error") {
      const name = p.toolName;
      const output = p.type === "tool-result" ? p.output : undefined;
      const call = calls.get(p.toolCallId);
      if (p.type === "tool-result" && p.preliminary) {
        if (
          call &&
          name === "run_command" &&
          output &&
          typeof output === "object" &&
          "live" in output &&
          typeof output.live === "string"
        ) {
          onTool({ ...call.activity, output: output.live });
        }
        continue;
      }
      if (name === "updatePlan") {
        const parsed = planSchema.safeParse(output);
        if (parsed.success) {
          const { title, description, steps } = parsed.data;
          const plan: AgentPlan = {
            title: redactToolOutput(title, secrets),
            description: description && redactToolOutput(description, secrets),
            steps: steps.map((step) => ({
              ...step,
              title: redactToolOutput(step.title, secrets),
            })),
          };
          onPlan?.(plan);

          // Existing chat and session views still read the task-array format.
          const tasks = plan.steps.map((step) => ({
            ...step,
            status: step.status === "running" ? "in_progress" : step.status,
          }));
          planJson = JSON.stringify(tasks);
          const marker = `\n\n<div data-plan='${markerJson(tasks)}'>\n\n</div>\n\n`;
          visibleText += marker;
          write(marker);
        }
        continue;
      }
      if (call) {
        const details = toolDetails(name, p.type, output, secrets);
        text[call.index] += toolDetailsMarker(details);
        onTool({
          ...call.activity,
          output: details.output,
          state: details.failed ? "error" : "complete",
        });
        calls.delete(p.toolCallId);
      }
      if (name === "shareFile") {
        const marker =
          typeof output === "string" && output.startsWith(SHARED_FILE_PREFIX)
            ? fileMarker(output.slice(SHARED_FILE_PREFIX.length))
            : activityMarker(name, "") +
              toolDetailsMarker({
                ...toolDetails(name, p.type, output, secrets),
                failed: true,
              });
        visibleText += marker;
        write(marker);
        continue;
      }
      if (!call && name !== "ask_user") {
        write(toolDetailsMarker(toolDetails(name, p.type, output, secrets)));
      }
      if (p.type === "tool-result") {
        const marker = suggestionsMarker(output, secrets);
        visibleText += marker;
        write(marker);
      }
    } else if (p.type === "error") {
      throw p.error;
    } else if (p.type === "abort") {
      throw new DOMException("The agent run was stopped.", "AbortError");
    }
  }
  const [response, usage] = await Promise.all([
    result.response,
    result.totalUsage?.catch(() => undefined),
  ]);
  return {
    messages: response.messages,
    text: text.join(""),
    visibleText,
    usage,
    planJson,
  };
}

function turnExtras(planJson: string | null, usage: AgentUsage | undefined) {
  const data: { plan?: string; usage?: string } = {};
  if (planJson) {
    try {
      const parsed = JSON.parse(planJson) as unknown;
      if (Array.isArray(parsed))
        data.plan = JSON.stringify(parsed).slice(0, 5000);
    } catch {
      // Ignore malformed plan JSON.
    }
  }
  if (usage && (usage.inputTokens || usage.outputTokens || usage.totalTokens)) {
    data.usage = JSON.stringify({
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      totalTokens:
        usage.totalTokens ??
        (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
      at: new Date().toISOString(),
    }).slice(0, 500);
  }
  return data;
}

export async function runAgentTurn(
  opts: Omit<Parameters<typeof streamAgent<SandboxToolset>>[0], "abortSignal">,
  {
    sessionId,
    controller,
    reply,
    secrets,
  }: {
    sessionId: string;
    controller: AbortController;
    reply: LiveReplyWriter;
    secrets: string[];
  },
  onText?: (delta: string) => void,
  onTool?: (activity: ToolActivity) => void,
  onPlan?: (plan: AgentPlan) => void,
): Promise<void> {
  if (activeTurns.get(sessionId)?.controller !== controller) {
    throw new Error("The agent turn is not reserved for this session.");
  }
  const result = streamAgent({ ...opts, abortSignal: controller.signal });
  const recordActivity = recordCommandActivity(sessionId, controller, reply);
  const turn = await drainAgentStream(
    result,
    (delta) => {
      reply.append(delta);
      onText?.(delta);
    },
    secrets,
    (activity) => {
      recordActivity(activity);
      onTool?.(activity);
    },
    onPlan,
  );

  if (!turn.visibleText.trim())
    throw new Error(
      "The agent finished without an assistant response. Retry the task.",
    );
  const content = turn.text.slice(0, LIMITS.replyChars);
  const toolLog = JSON.stringify(
    sanitizeToolHistory(
      trimToolLog([...opts.modelHistory, ...turn.messages]),
      secrets,
    ),
  );
  await snapshotWorkspaceDiff(sessionId);
  controller.signal.throwIfAborted();
  await updateMessageList(sessionId, (messages) => {
    controller.signal.throwIfAborted();
    messages.push(chatMessage(sessionId, "assistant", content, reply.id));
    return { status: "idle", toolLog, ...turnExtras(turn.planJson, turn.usage) };
  });
}

export function stopAgentTurn(sessionId: string): boolean {
  const active = activeTurns.get(sessionId);
  if (!active) return false;
  // Keep the reservation until the owning turn unwinds in its finally block.
  // Releasing it here would allow a new turn to start while the aborted turn can
  // still write a stale terminal status.
  active.controller.abort();
  return true;
}

export function releaseAgentTurn(
  sessionId: string,
  controller: AbortController,
): void {
  if (activeTurns.get(sessionId)?.controller === controller)
    activeTurns.delete(sessionId);
}

export async function checkAgentModel(
  sessionId: string,
  model: string,
): Promise<string | null> {
  if (env.OPENROUTER_API_KEY || env.NODE_ENV === "test") return null;

  const error =
    "The agent could not start because OPENROUTER_API_KEY is not configured.";
  await prisma.projectSession.update({
    where: { id: sessionId },
    data: { model, status: "failed", lastError: error },
  });
  return error;
}

// Run the opening prompt after provisioning, before a chat stream connects.
export async function runInitialTurn(sessionId: string): Promise<void> {
  let controller: AbortController | null = null;
  let liveReply: LiveReplyWriter | null = null;
  try {
    controller = claimAgentTurn(sessionId, "initial");
    if (!controller) return;
    liveReply = await openLiveReply(sessionId, "initial", controller);
    if (!liveReply) return;
    const session = await prisma.projectSession.findUnique({
      where: { id: sessionId },
      include: { project: true },
      omit: { messageList: false },
    });
    if (!session || session.sandboxStatus !== "ready") return;
    if (
      readMessageList(session.messageList).some((message) => message.role === "assistant")
    ) return;

    const modelId = session.model || env.MODEL;
    if (await checkAgentModel(sessionId, modelId)) return;
    if (!session.model) {
      await prisma.projectSession.update({
        where: { id: sessionId },
        data: { model: modelId },
      });
    }

    const modelHistory = await loadToolLog(sessionId);
    if (!modelHistory.some((m) => m.role === "user")) {
      await prisma.projectSession.update({
        where: { id: sessionId },
        data: {
          status: "failed",
          lastError: "The opening prompt is missing; start a new task.",
        },
      });
      return;
    }

    const secrets = Object.values(projectEnvVars(session.project.envVars));
    const connected = await connectSandboxTools(session.sandboxId, secrets);
    if (!connected) {
      await snapshotWorkspaceDiff(sessionId);
      await prisma.projectSession.update({
        where: { id: sessionId },
        data: {
          status: "failed",
          sandboxStatus: "error",
          lastError:
            "Workspace sandbox is unavailable. Reconnect the sandbox, then retry.",
        },
      });
      return;
    }
    const { tools, projectInstructions } = connected;
    controller.signal.throwIfAborted();
    await prisma.projectSession.update({
      where: { id: sessionId },
      data: {
        status: "running",
        lastError: null,
      },
    });

    await runAgentTurn(
      {
        repo: session.project.repo,
        branch: session.branch,
        modelHistory,
        tools,
        projectInstructions,
      },
      { sessionId, controller, reply: liveReply, secrets },
    );
  } catch (error) {
    await failAgentTurn(sessionId, error, controller?.signal);
  } finally {
    await liveReply?.close();
    if (controller) releaseAgentTurn(sessionId, controller);
  }
}

export async function failAgentTurn(
  sessionId: string,
  error: unknown,
  signal?: AbortSignal,
): Promise<string> {
  const stopped =
    signal?.aborted || (error instanceof Error && error.name === "AbortError");
  if (!stopped) console.error("Agent turn failed", error);
  const message = stopped
    ? "The agent run was stopped."
    : error instanceof Error
      ? error.message.slice(0, 500)
      : "The agent run failed. Retry the task.";
  await snapshotWorkspaceDiff(sessionId).catch(() => undefined);
  await prisma.projectSession
    .update({
      where: { id: sessionId },
      data: {
        status: stopped ? "stopped" : "failed",
        lastError: message,
      },
    })
    .catch(() => undefined);
  return message;
}
