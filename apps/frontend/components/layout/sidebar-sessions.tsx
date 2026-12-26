"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { IconArchive, IconGitBranch } from "@tabler/icons-react";
import { toast } from "sonner";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useConfirm } from "@/components/ui/confirm";
import { statusLabel } from "@/components/ui/status-dot";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { basename, timeAgo, timestamp } from "@/lib/format";
import { pageUrl, uniqueItems, type Page } from "@/lib/page";

type Session = {
  id: string;
  title: string;
  status: string;
  sandboxStatus: string;
  branch: string;
  model: string;
  updatedAt: string;
  createdAt: string;
  archivedAt: string | null;
  project: { repo: string };
};

function sandboxLabel(status: string) {
  if (status === "ready") return "Ready";
  if (status === "error") return "Failed";
  if (["pending", "creating", "cloning", "setting-up"].includes(status)) return "Starting";
  return status || "Unknown";
}

function sessionStatusLabel(status: string) {
  if (status === "archived") return "Archived";
  if (status === "queued") return "Queued";
  if (status === "interrupted") return "Interrupted";
  if (status === "failed" || status === "error") return "Error";
  return statusLabel(status);
}

function SessionRow({
  session,
  active,
  onNavigate,
}: {
  session: Session;
  active: boolean;
  onNavigate: () => void;
}) {
  const { isMobile } = useSidebar();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const tooltipId = useId();
  const title = session.title.trim() || "Untitled session";
  const repo = session.project.repo;
  const project = repo ? basename(repo).replace(/\.git$/, "") : "Empty sandbox";
  const branch = session.branch || "No branch";
  const model = session.model?.split("/").at(-1) || "Unknown model";
  const status = session.archivedAt
    ? "archived"
    : session.status === "failed" ||
        (session.status === "idle" && session.sandboxStatus === "error")
      ? "error"
      : session.status;
  const archiveMutation = useMutation({
    mutationFn: () => api(`/api/sessions/${session.id}/archive`, { method: "POST" }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["project-sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
      ]);
      toast.success("Session archived");
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : "Could not archive session"),
  });

  async function confirmArchive() {
    if (archiveMutation.isPending || confirmingArchive) return;
    setConfirmingArchive(true);
    try {
      const accepted = await confirm({
        title: "Archive this session?",
        description: `“${title}” will be hidden from the workspace and its sandbox will stop. Chat history and the last recovery patch remain stored.`,
        confirmLabel: "Archive session",
        destructive: true,
      });
      if (accepted) archiveMutation.mutate();
    } finally {
      setConfirmingArchive(false);
    }
  }

  return (
    <SidebarMenuItem>
      <Tooltip>
        <TooltipTrigger
          delay={350}
          render={<Link href={`/home/s/${session.id}`} onNavigate={onNavigate} />}
          aria-current={active ? "page" : undefined}
          aria-describedby={tooltipId}
          className="flex min-w-0 flex-col gap-1 rounded-md px-2.5 py-2.5 text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset aria-[current=page]:bg-sidebar-accent"
        >
          <span className="flex min-w-0 items-center justify-between gap-2 text-xs leading-4 text-muted-foreground">
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="flex size-4 shrink-0 items-center justify-center rounded bg-warning-muted text-[6px] font-bold uppercase text-warning"
              >
                {project.slice(0, 2)}
              </span>
              <span className="truncate">{project}</span>
            </span>
            <span
              className={
                session.archivedAt
                  ? "shrink-0"
                  : "shrink-0 group-hover/menu-item:invisible group-focus-within/menu-item:invisible max-md:invisible"
              }
            >
              {timeAgo(session.createdAt)}
            </span>
          </span>
          <span className="truncate text-sm leading-5 font-medium">{title}</span>
          <span className="flex min-w-0 items-center justify-between gap-2 text-xs leading-4">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <IconGitBranch aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{branch}</span>
            </span>
            <span
              data-status={status}
              className="flex shrink-0 items-center gap-1.5 text-muted-foreground data-[status=error]:text-danger data-[status=interrupted]:text-warning data-[status=queued]:text-warning data-[status=running]:text-success"
            >
              <span
                data-status={status}
                className="size-1.5 shrink-0 rounded-full bg-current"
                aria-hidden="true"
              />
              {sessionStatusLabel(status)}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent
          id={tooltipId}
          role="tooltip"
          side={isMobile ? "top" : "right"}
          sideOffset={10}
          className="block max-w-[min(19rem,calc(100vw-2rem))] p-3"
        >
          <div className="font-semibold [overflow-wrap:anywhere]">{title}</div>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 [&>dd]:[overflow-wrap:anywhere] [&>dt]:opacity-75">
            <dt>Project</dt>
            <dd>{repo || project}</dd>
            <dt>Branch</dt>
            <dd>{branch}</dd>
            <dt>Model</dt>
            <dd>{session.model || model}</dd>
            <dt>Status</dt>
            <dd>{sessionStatusLabel(status)}</dd>
            {!session.archivedAt && (
              <>
                <dt>Sandbox</dt>
                <dd>{sandboxLabel(session.sandboxStatus)}</dd>
              </>
            )}
            <dt>Created</dt>
            <dd>{timestamp(session.createdAt)}</dd>
            {session.archivedAt ? (
              <>
                <dt>Archived</dt>
                <dd>{timestamp(session.archivedAt)}</dd>
              </>
            ) : (
              <>
                <dt>Updated</dt>
                <dd>{timestamp(session.updatedAt)}</dd>
              </>
            )}
          </dl>
        </TooltipContent>
      </Tooltip>
      {!session.archivedAt && (
        <button
          type="button"
          aria-label={`Archive ${title}`}
          title="Archive session"
          disabled={archiveMutation.isPending || confirmingArchive}
          onClick={() => void confirmArchive()}
          className="absolute top-0 right-1 flex size-8 items-center justify-center text-muted-foreground opacity-0 outline-none hover:text-sidebar-foreground focus-visible:opacity-100 disabled:opacity-50 group-hover/menu-item:opacity-100 group-focus-within/menu-item:opacity-100 max-md:opacity-100 transition-colors"
        >
          <IconArchive aria-hidden="true" className="size-4" />
        </button>
      )}
    </SidebarMenuItem>
  );
}

export function SidebarSessions({
  search,
  archived = false,
  pathname,
  onNavigate,
}: {
  search: string;
  archived?: boolean;
  pathname: string;
  onNavigate: () => void;
}) {
  const params = new URLSearchParams();
  if (archived) params.set("archived", "true");
  if (search) params.set("q", search);
  const endpoint = params.size ? `/api/sessions?${params}` : "/api/sessions";
  const sessionsQuery = useInfiniteQuery({
    queryKey: archived
      ? ["sessions", { archived, search }]
      : search
        ? ["sessions", search]
        : ["sessions"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api<Page<Session>>(pageUrl(endpoint, pageParam), { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
    refetchInterval: (query) =>
      !archived && (query.state.data?.pages.length ?? 0) <= 1 ? 15000 : false,
  });
  const sessions = sessionsQuery.data ? uniqueItems(sessionsQuery.data.pages) : [];

  if (sessionsQuery.isPending) {
    return (
      <div role="status" aria-label="Loading sessions" className="grid gap-1.5">
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-24 w-full rounded-lg" />
      </div>
    );
  }

  if (sessionsQuery.isError && !sessionsQuery.data) {
    return (
      <SidebarMenuButton onClick={() => void sessionsQuery.refetch()}>
        {archived ? "Retry loading archive" : "Retry loading inbox"}
      </SidebarMenuButton>
    );
  }

  if (sessions.length === 0) {
    return (
      <p className="px-2 py-2 text-xs text-muted-foreground">
        {search ? "No matching sessions." : archived ? "No archived sessions." : "No sessions yet."}
      </p>
    );
  }

  return (
    <SidebarMenu className="gap-0.5">
      {sessions.map((session) => (
        <SessionRow
          key={session.id}
          session={session}
          active={pathname === `/home/s/${session.id}`}
          onNavigate={onNavigate}
        />
      ))}
      {sessionsQuery.hasNextPage && (
        <SidebarMenuItem>
          <SidebarMenuButton
            disabled={sessionsQuery.isFetching}
            onClick={() => void sessionsQuery.fetchNextPage()}
          >
            {sessionsQuery.isFetchingNextPage
              ? "Loading sessions…"
              : sessionsQuery.isFetchNextPageError
                ? "Retry loading sessions"
                : "Load older sessions"}
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
    </SidebarMenu>
  );
}
