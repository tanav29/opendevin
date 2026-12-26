"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import dynamic from "next/dynamic";
import { IconArrowLeft, IconGitBranch, IconLayoutSidebarRight } from "@tabler/icons-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ApiErrorState, asApiError, isNotFoundError } from "@/components/api-error-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { usePanelPrefs } from "./panel-prefs";
import { API, api, ApiError } from "@/lib/api";
import { pageUrl, type Page } from "@/lib/page";
import DevRunButton from "./dev-run-button";
import SessionInfo from "./session-info";
import ChatComposer from "@/components/chat/composer";
import { parseSuggestions } from "@/components/chat/suggestions";
import ChatQuestionnaire, { parseQuestion } from "@/components/chat/questionnaire";
import { Conversation } from "@/components/ai-elements/conversation";
import { PromptAttachments } from "@/components/ai-elements/attachments";
import { Reasoning, Tool } from "@/components/ai-elements/activity";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import { ContextDetails } from "@/components/chat/context-details";
import {
  MAX_MESSAGE_CHARS,
  serializeAttachments,
  useAttachments,
} from "@/components/chat/use-attachments";
import { serializeSkills, useSkills } from "@/components/chat/use-skills";
import { SkillChips, SkillsButton } from "@/components/chat/skills-modal";
const ChatMessageRow = dynamic(() => import("@/components/chat/message-row"), {
  ssr: false,
});
const SessionPanel = dynamic(() => import("./session-panel"), {
  ssr: false,
  loading: () => <aside className="hidden w-[min(30vw,480px)] shrink-0 md:block" />,
});
import {
  downloadPatch,
  PROVISIONING_SANDBOX,
  type ChatMessage,
  type SessionDetail,
  type SessionStatus,
} from "./lib";
import { HugeiconsIcon } from "@hugeicons/react";
import { Attachment01Icon } from "@hugeicons/core-free-icons";
import { useComposerDraft } from "@/hooks/use-composer-draft";

type MessagePage = Page<ChatMessage> & { version: number };

type ReconnectConflict = {
  message: string;
  patchAvailable: boolean;
  capturedAt: string | null;
};

function ReconnectConflictDialog({
  conflict,
  reconnecting,
  onOpenChange,
  onReview,
  onDownload,
  onConfirm,
}: {
  conflict: ReconnectConflict | null;
  reconnecting: boolean;
  onOpenChange: (open: boolean) => void;
  onReview: () => void;
  onDownload: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={Boolean(conflict)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Replace the workspace?</DialogTitle>
          <DialogDescription>{conflict?.message}</DialogDescription>
        </DialogHeader>
        {conflict?.patchAvailable && (
          <div className="rounded-lg border bg-muted/30 p-3 text-[13px] leading-5">
            <p className="font-medium">A saved patch is available.</p>
            <p className="mt-1 text-muted-foreground">
              It is review/download only and will not be applied to the replacement sandbox.
              {conflict.capturedAt
                ? ` Captured ${new Date(conflict.capturedAt).toLocaleString()}.`
                : ""}
            </p>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {conflict?.patchAvailable && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={onReview}>
                Review patch
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={onDownload}>
                Download patch
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={onConfirm}
            disabled={reconnecting}
          >
            {reconnecting ? "Replacing workspace…" : "Replace workspace"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <SessionView key={id} sessionId={id} />;
}

function SessionView({ sessionId }: { sessionId: string }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [transcript, setTranscript] = useState<MessagePage | null>(null);
  const messages = transcript?.items ?? [];
  const olderCursor = transcript?.nextCursor ?? null;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const messageEndpoint = `/api/sessions/${sessionId}/messages`;

  const refreshTranscript = useCallback(
    async (signal?: AbortSignal) => {
      const page = await api<MessagePage>(messageEndpoint, { signal });
      if (signal?.aborted) return;
      setTranscript((current) => {
        if (!current) return page;
        if (current.version >= page.version) return current;
        const incoming = new Set(page.items.map((message) => message.id));
        const overlap = current.items.findIndex((message) => incoming.has(message.id));
        if (overlap < 0) return page;
        return {
          ...page,
          nextCursor: current.nextCursor,
          items: [...current.items.slice(0, overlap), ...page.items],
        };
      });
    },
    [messageEndpoint],
  );

  async function loadOlderMessages() {
    if (!olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const older = await api<MessagePage>(pageUrl(messageEndpoint, olderCursor));
      setTranscript((current) =>
        current?.nextCursor === olderCursor
          ? { ...current, items: [...older.items, ...current.items], nextCursor: older.nextCursor }
          : current,
      );
    } catch (error) {
      toast.error(asApiError(error).message);
    } finally {
      setLoadingOlder(false);
    }
  }
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [input, setInput, draftReady, clearDraft] = useComposerDraft(
    sessionId ? `session:${sessionId}` : null,
  );
  const pendingDraft = useRef<(() => void) | null>(null);
  const [sending, setSending] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectConflict, setReconnectConflict] = useState<ReconnectConflict | null>(null);
  const [killing, setKilling] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { attachments, addFiles, removeAttachment, resetAttachments } = useAttachments();
  const { skills, toggle: toggleSkill, remove: removeSkill, resetSkills } = useSkills();
  const chatTransport = useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        api: `${API}/api/sessions/${sessionId}/chat`,
        credentials: "include",
        prepareSendMessagesRequest: ({ messages: outgoing, body }) => ({
          body: {
            message:
              outgoing
                .at(-1)
                ?.parts.filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("") ?? "",
            ...body,
          },
        }),
      }),
    [sessionId],
  );
  const {
    messages: liveMessages,
    sendMessage: streamMessage,
    stop: stopStreaming,
    setMessages: setLiveMessages,
    status: chatStatus,
  } = useChat({
    id: sessionId,
    transport: chatTransport,
    onError: (error) => toast.error(error.message),
    onFinish: ({ isAbort, isError, isDisconnect }) => {
      if (!isAbort && !isError && !isDisconnect) pendingDraft.current?.();
      pendingDraft.current = null;
    },
  });
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [prefs, setPrefs] = usePanelPrefs();

  const refresh = useCallback(
    async ({
      includeMessages = true,
      showLoading = false,
      signal,
    }: {
      includeMessages?: boolean;
      showLoading?: boolean;
      signal?: AbortSignal;
    } = {}) => {
      const id = sessionId;
      if (showLoading) setLoading(true);
      try {
        const statusRequest = api<SessionStatus>(`/api/sessions/${id}/status`, { signal });
        const [detailResult, statusResult, messagesResult] = await Promise.allSettled([
          api<SessionDetail>(`/api/sessions/${id}`, { signal }),
          statusRequest,
          includeMessages ? refreshTranscript(signal) : Promise.resolve(),
        ]);

        if (signal?.aborted) return;
        if (detailResult.status === "fulfilled") setDetail(detailResult.value);
        if (statusResult.status === "fulfilled") setStatus(statusResult.value);

        const failure = [detailResult, statusResult, messagesResult].find(
          (result) => result.status === "rejected",
        );
        if (failure && failure.status === "rejected") {
          setLoadError(asApiError(failure.reason));
        } else {
          setLoadError(null);
        }
      } finally {
        if (showLoading && !signal?.aborted) setLoading(false);
      }
    },
    [sessionId, refreshTranscript],
  );

  useEffect(() => {
    try {
      window.localStorage.setItem("opendevin:selected-session", sessionId);
    } catch {}
    const controller = new AbortController();
    void refresh({ showLoading: true, signal: controller.signal });
    return () => controller.abort();
  }, [sessionId, refresh]);

  const sandboxStatus = status?.sandboxStatus ?? detail?.sandboxStatus ?? "pending";
  const lifecycle = status?.lifecycle;
  const provisioningPhase =
    lifecycle?.provisioning ??
    (sandboxStatus === "ready" && status?.sandboxAvailable === false
      ? "unavailable"
      : sandboxStatus);
  const agentStatus = lifecycle?.agent ?? status?.status ?? detail?.status ?? "idle";
  const activeAgent = agentStatus === "running" || lifecycle?.activeTurn === true;
  const agentQueued = agentStatus === "queued";
  const agentBusy = activeAgent || agentQueued;
  useEffect(() => {
    const controller = new AbortController();
    const statusUrl = `/api/sessions/${sessionId}/status`;
    const stream =
      typeof EventSource === "undefined"
        ? null
        : new EventSource(`${API}/api/sessions/${sessionId}/events`, { withCredentials: true });
    let timer: ReturnType<typeof setInterval> | undefined;
    let refreshing = false;
    let streamVersion = 0;
    async function poll() {
      if (refreshing) return;
      refreshing = true;
      const version = streamVersion;
      try {
        const next = await api<SessionStatus>(statusUrl, { signal: controller.signal });
        if (version === streamVersion && !controller.signal.aborted) setStatus(next);
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
          stopPolling();
          stream?.close();
        }
      } finally {
        refreshing = false;
      }
    }
    function startPolling() {
      if (!timer && !controller.signal.aborted) timer = setInterval(poll, 3000);
    }
    function stopPolling() {
      clearInterval(timer);
      timer = undefined;
    }
    if (stream) {
      stream.onmessage = ({ data }) => {
        streamVersion++;
        stopPolling();
        setStatus(JSON.parse(data) as SessionStatus);
      };
      stream.onerror = startPolling;
    }
    // Use HTTP while the stream is connecting or a proxy is buffering it.
    startPolling();
    return () => {
      controller.abort();
      stream?.close();
      stopPolling();
    };
  }, [sessionId]);

  const messageVersion = status?.messageVersion;
  const loadedVersion = transcript?.version;
  useEffect(() => {
    if (
      loadedVersion === undefined ||
      messageVersion === undefined ||
      loadedVersion >= messageVersion
    )
      return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function sync() {
      void refreshTranscript(controller.signal).catch(() => {
        if (!controller.signal.aborted) timer = setTimeout(sync, 3000);
      });
    }
    sync();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [loadedVersion, messageVersion, refreshTranscript]);

  async function reconnect(confirmReplace = false) {
    if (!sessionId || reconnecting) return;
    setReconnecting(true);
    try {
      const result = await api<{
        replaced?: boolean;
        reattached?: boolean;
      }>(
        `/api/sessions/${sessionId}/reconnect`,
        {
          method: "POST",
          body: JSON.stringify({ confirmReplace }),
        },
        300_000,
      );
      setReconnectConflict(null);
      if (result.replaced) {
        toast.info("Fresh sandbox created. You can review saved changes in Git.");
      } else if (result.reattached) {
        toast.success("Reconnected to the existing sandbox.");
      }
      await refresh({ includeMessages: false });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === "sandbox_reconnect_dirty"
      ) {
        const details = error.details as
          | { patch?: { available?: boolean; capturedAt?: string | null } }
          | undefined;
        setReconnectConflict({
          message: error.message,
          patchAvailable: Boolean(details?.patch?.available),
          capturedAt: details?.patch?.capturedAt ?? null,
        });
      } else if (error instanceof ApiError) {
        toast.error(error.message);
      } else {
        toast.error("Could not reconnect sandbox: the server is unreachable.");
      }
    } finally {
      setReconnecting(false);
    }
  }

  async function downloadRecoveryPatch() {
    try {
      const result = await api<{ diff?: string }>(
        `/api/sessions/${sessionId}/diff?saved=1`,
        undefined,
        60_000,
      );
      if (!result.diff) {
        toast.info("No recovery patch is available for this session.");
        return;
      }
      downloadPatch(result.diff, `session-${sessionId.slice(-8)}-recovery.patch`);
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : "Could not download the recovery patch.",
      );
    }
  }

  async function sendMessage(text: string, questionMessageId?: string) {
    const trimmed = text.trim();
    if (
      (!trimmed && attachments.length === 0 && skills.length === 0) ||
      !sessionId ||
      sending ||
      agentBusy ||
      !ready
    )
      return;
    const blocks = (
      questionMessageId ? [] : [serializeAttachments(attachments), serializeSkills(skills)]
    )
      .filter(Boolean)
      .join("\n\n");
    const full = trimmed ? (blocks ? `${trimmed}\n\n${blocks}` : trimmed) : blocks;
    if (full.length > MAX_MESSAGE_CHARS) {
      toast.error(`Message exceeds the ${MAX_MESSAGE_CHARS.toLocaleString()}-character limit.`);
      return;
    }
    pendingDraft.current =
      !questionMessageId && text === input
        ? () => {
            clearDraft(input);
            resetAttachments();
            resetSkills();
          }
        : null;
    setSending(true);
    try {
      if (questionMessageId) {
        await streamMessage(undefined, {
          body: { message: full, questionAnswer: { messageId: questionMessageId } },
        });
      } else {
        await streamMessage({ text: full });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        toast.info("Stopped. The server run was cancelled.");
      } else {
        toast.error(err instanceof Error ? err.message : "Couldn't reach the agent. Try again.");
      }
    } finally {
      await refresh();
      setLiveMessages([]);
      setSending(false);
    }
  }

  function stop() {
    stopStreaming();
    // Server-side abort: actually stops the model turn, not just the stream.
    if (sessionId) {
      void api(`/api/sessions/${sessionId}/stop`, {
        method: "POST",
      })
        .then(() => refresh())
        .catch(() => undefined);
    }
  }

  async function kill() {
    if (
      !sessionId ||
      killing ||
      !window.confirm("Kill this sandbox? The terminal and preview stop; chat history stays.")
    )
      return;
    setKilling(true);
    try {
      await api(`/api/sessions/${sessionId}/kill`, { method: "POST" });
      await refresh({ includeMessages: false });
    } catch {
      toast.error("Could not kill sandbox: the server is unreachable.");
    } finally {
      setKilling(false);
    }
  }

  async function removeSession() {
    if (
      !sessionId ||
      deleting ||
      !window.confirm("Delete this session and its sandbox? This cannot be undone.")
    )
      return;
    setDeleting(true);
    try {
      await api(`/api/sessions/${sessionId}`, {
        method: "DELETE",
      });
      window.location.href = detail ? `/home/p/${detail.projectId}` : "/home";
    } catch {
      toast.error("Could not delete session: the server is unreachable.");
      setDeleting(false);
    }
  }

  const ready = provisioningPhase === "ready" && (status?.sandboxAvailable ?? false);
  let composerLoadingMessage: string | undefined;
  if (loading && !detail && !status) {
    composerLoadingMessage = "Loading session…";
  } else if (reconnecting || (!loadError && PROVISIONING_SANDBOX.has(provisioningPhase))) {
    composerLoadingMessage = "Sandbox is waking up…";
  } else if (ready && agentQueued) {
    composerLoadingMessage = "Agent is waking up…";
  }
  const chatDisabled = !ready || sending || agentBusy || reconnecting;
  const sessionNotFound = isNotFoundError(loadError);
  const latestMessage = messages.at(-1);
  const cachedReply = status?.liveReply;
  const savedMessageIds = new Set(messages.map((message) => message.id));
  const visibleLiveMessages = liveMessages.filter((message) => !savedMessageIds.has(message.id));
  if (!sending && cachedReply?.content && !savedMessageIds.has(cachedReply.id)) {
    visibleLiveMessages.push({
      id: cachedReply.id,
      role: "assistant",
      parts: [
        { type: "text", text: cachedReply.content },
        ...cachedReply.tools.map((tool) => ({
          type: "data-tool-activity" as const,
          id: tool.id,
          data: tool,
        })),
      ],
    });
  }
  const question =
    latestMessage?.role === "assistant" ? parseQuestion(latestMessage.content) : null;
  const suggestions =
    latestMessage?.role === "assistant" ? parseSuggestions(latestMessage.content) : [];

  if (loadError && !detail && !loading) {
    return (
      <main className="relative flex min-h-screen items-center justify-center bg-background p-6">
        <div className="absolute left-3 top-3">
          <SidebarTrigger />
        </div>
        <div className="w-full max-w-md space-y-4">
          <ApiErrorState
            error={loadError}
            title={sessionNotFound ? "Session not found" : "Session unavailable"}
            description={
              sessionNotFound
                ? "It may have been deleted or you may not have access."
                : "We couldn't load this session. Retry when the API is reachable."
            }
            onRetry={
              sessionNotFound
                ? undefined
                : () => {
                    void refresh({ showLoading: true });
                  }
            }
          />
          <Button variant="ghost" size="sm" onClick={() => (window.location.href = "/home")}>
            <IconArrowLeft /> Back to dashboard
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className="flex h-screen w-full min-w-0 flex-col bg-background">
      <header className="z-10 flex h-12 shrink-0 items-center justify-between gap-3 border-b bg-background px-3">
        <div className="flex min-w-0 items-center gap-2">
          <SidebarTrigger />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Back to project"
            onClick={() =>
              (window.location.href = detail ? `/home/p/${detail.projectId}` : "/home")
            }
          >
            <IconArrowLeft />
          </Button>
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <h1 className="truncate font-medium">{detail?.title || "Loading session…"}</h1>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DevRunButton
            sessionId={sessionId}
            sandboxReady={ready}
            devCommand={status?.devCommand}
            devPort={status?.devPort}
            onOpened={() => setPrefs({ ...prefs, open: true, tab: "preview" })}
            onError={(message) => toast.error(message)}
          />
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button
                variant={prefs.open ? "outline" : "secondary"}
                size="icon-sm"
                aria-label={prefs.open ? "Hide workspace panel" : "Show workspace panel"}
                onClick={() => setPrefs({ ...prefs, open: !prefs.open })}
              >
                <IconLayoutSidebarRight />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {prefs.open ? "Hide workspace panel" : "Show workspace panel"}
            </TooltipContent>
          </Tooltip>
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1">
        <section
          aria-label="Agent conversation"
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
        >
          <Conversation className="flex-1">
            {olderCursor && (
              <Button
                className="self-center"
                type="button"
                size="sm"
                variant="ghost"
                disabled={loadingOlder}
                onClick={() => void loadOlderMessages()}
              >
                {loadingOlder ? "Loading messages?" : "Load older messages"}
              </Button>
            )}
            {messages.map((message) => (
              <MessageScrollerItem
                key={message.id}
                messageId={message.id}
                scrollAnchor={message.role === "user"}
              >
                <ChatMessageRow
                  role={message.role === "user" ? "user" : "assistant"}
                  content={message.content}
                />
              </MessageScrollerItem>
            ))}
            {/* Historical and streaming messages have different source shapes. */}
            {visibleLiveMessages.map((message) => (
              <MessageScrollerItem
                key={message.id}
                messageId={message.id}
                scrollAnchor={message.role === "user"}
              >
                <ChatMessageRow
                  role={message.role === "user" ? "user" : "assistant"}
                  parts={message.parts}
                  isStreaming={
                    message.id === cachedReply?.id ||
                    (chatStatus === "streaming" && message === liveMessages.at(-1))
                  }
                />
              </MessageScrollerItem>
            ))}
            {agentStatus === "failed" && (status?.lastError || detail?.lastError) && (
              <div role="alert" className="rounded-md border border-destructive/40 p-4 text-sm">
                <p className="font-medium text-destructive">Agent run failed</p>
                <p className="mt-1 whitespace-pre-wrap">{status?.lastError || detail?.lastError}</p>
                {messages.at(-1)?.role === "user" && (
                  <Button
                    className="mt-3"
                    size="sm"
                    variant="outline"
                    disabled={chatDisabled}
                    onClick={() => void sendMessage(messages.at(-1)!.content)}
                  >
                    Retry last message
                  </Button>
                )}
              </div>
            )}
            {activeAgent &&
              !sending &&
              !cachedReply?.content &&
              messages.at(-1)?.role === "user" &&
              status?.commands?.map(({ id, ...command }) => <Tool key={id} {...command} />)}
            {(activeAgent || sending) && visibleLiveMessages.at(-1)?.role !== "assistant" && (
              <Reasoning running />
            )}
            {ready &&
              !composerLoadingMessage &&
              messages.length === 0 &&
              visibleLiveMessages.length === 0 &&
              !activeAgent &&
              !sending && (
                <p className="my-auto py-12 text-center text-sm text-muted-foreground">
                  Send a message to start working with the agent.
                </p>
              )}
          </Conversation>
          <div className="z-20 w-full shrink-0 px-4 pb-4 pt-2">
            <ChatComposer
              sessionId={sessionId}
              suggestions={suggestions}
              onSuggestion={(suggestion) => void sendMessage(suggestion)}
              questionnaire={
                question && !question.answered ? (
                  <ChatQuestionnaire
                    key={latestMessage!.id}
                    question={question}
                    disabled={chatDisabled}
                    onSubmit={(answer) => void sendMessage(answer, latestMessage!.id)}
                  />
                ) : undefined
              }
              value={input}
              onValueChange={setInput}
              onSubmit={() => void sendMessage(input)}
              onStop={stop}
              busy={sending || activeAgent}
              loadingMessage={composerLoadingMessage}
              disabled={chatDisabled || !draftReady}
              canSend={Boolean(input.trim()) || attachments.length > 0 || skills.length > 0}
              placeholder="Tell the agent what to do…"
              onPasteFiles={(files) => void addFiles(files)}
              onDropFiles={(files) => void addFiles(files)}
              attachments={<PromptAttachments files={attachments} onRemove={removeAttachment} />}
              skills={
                skills.length > 0 ? (
                  <SkillChips skills={skills} onRemove={removeSkill} />
                ) : undefined
              }
              notice={
                (activeAgent || agentQueued) && !sending ? (
                  <p className="px-4 pt-3 text-xs text-muted-foreground" role="status">
                    {agentQueued
                      ? "The agent is preparing this task. It will be ready for a new message shortly."
                      : "An agent turn is running, possibly in another tab. Stop it before sending a new message."}
                  </p>
                ) : undefined
              }
              actions={
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    disabled={chatDisabled}
                    onChange={(e) => {
                      if (e.target.files) void addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <SkillsButton selected={skills} onToggle={toggleSkill} disabled={chatDisabled} />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => fileRef.current?.click()}
                    disabled={chatDisabled}
                    className="px-2 text-[12px]"
                    aria-label="Attach files"
                  >
                    <HugeiconsIcon icon={Attachment01Icon} size={18} strokeWidth={1.8} />
                  </Button>
                  <p className="hidden px-1 text-[11px] text-muted-foreground lg:block">
                    {status?.plan && status.plan.length > 0
                      ? `Plan ${status.plan.filter((t) => t.status === "done").length}/${status.plan.length}`
                      : ""}
                  </p>
                  <ContextDetails usage={status?.usage} model={status?.model || detail?.model} />
                  {(status?.branch || detail?.branch) && (
                    <span
                      className="flex min-w-0 max-w-28 items-center gap-1 text-xs text-muted-foreground sm:max-w-48"
                      title={status?.branch || detail?.branch}
                    >
                      <IconGitBranch className="size-3.5 shrink-0" />
                      <span className="truncate">{status?.branch || detail?.branch}</span>
                    </span>
                  )}
                </>
              }
            />
          </div>
        </section>

        <SessionPanel
          sessionId={sessionId}
          sandboxId={status?.sandboxId || detail?.sandboxId || ""}
          sandboxReady={ready}
          defaultTitle={detail?.title || ""}
          prefs={prefs}
          onPrefs={setPrefs}
          sessionInfo={
            <SessionInfo
              sessionId={sessionId}
              detail={detail}
              status={status}
              onReconnect={() => void reconnect()}
              onKill={() => void kill()}
              reconnecting={reconnecting}
              killing={killing}
              onDelete={() => void removeSession()}
              deleting={deleting}
            />
          }
          onReconnect={() => void reconnect()}
          onCommitted={() => void refresh({ includeMessages: false })}
          defaultPort={status?.devPort}
        />
      </div>
      <ReconnectConflictDialog
        conflict={reconnectConflict}
        reconnecting={reconnecting}
        onOpenChange={(open) => {
          if (!open) setReconnectConflict(null);
        }}
        onReview={() => {
          setReconnectConflict(null);
          setPrefs({ ...prefs, open: true, tab: "changes" });
        }}
        onDownload={() => void downloadRecoveryPatch()}
        onConfirm={() => void reconnect(true)}
      />
    </main>
  );
}
