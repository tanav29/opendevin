"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { IconTerminal } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { PageHeader, PageShell, PageContainer } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import TaskForm from "@/components/task-form";
import { ApiErrorState } from "@/components/api-error-state";
import { api } from "@/lib/api";
import { pageUrl, type Page } from "@/lib/page";
import { useSession } from "@/hooks/use-session";
import { SessionSummary } from "@/components/session-summary";
import { redirect } from "next/navigation";
import { IconCode, IconRefresh } from "@tabler/icons-react";

type Project = {
  id: string;
  repo: string;
};
type Session = {
  id: string;
  title: string;
  status: string;
  sandboxStatus: string;
  branch: string;
  createdAt: string;
  updatedAt: string;
  projectId: string;
  project?: { id: string; repo: string };
};

const EMPTY_PROJECTS: Project[] = [];
const EMPTY_SESSIONS: Session[] = [];

function AuthChecking() {
  return (
    <main className="min-h-svh flex items-center justify-center bg-background px-6">
      <div className="flex max-w-sm flex-col items-center text-center">
        <div className="mb-5 flex size-11 items-center justify-center rounded-xl border bg-card shadow-sm">
          <IconCode className="size-5 text-muted-foreground" />
        </div>
        <p className="font-serif text-lg font-medium">OpenDevin</p>
        <p className="mt-2 text-sm text-muted-foreground">Checking your session…</p>
        <div className="mt-5 h-1 w-24 overflow-hidden rounded-full bg-muted">
          <div className="h-full w-1/2 animate-pulse rounded-full bg-foreground" />
        </div>
      </div>
    </main>
  );
}

function AuthUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="min-h-svh flex items-center justify-center bg-background px-6">
      <div className="w-full max-w-sm text-center">
        <div className="mb-5 flex size-11 items-center justify-center rounded-xl border bg-card shadow-sm">
          <IconCode className="size-5 text-muted-foreground" />
        </div>
        <h1 className="font-serif text-lg font-medium">OpenDevin is temporarily unavailable</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          We couldn&apos;t verify your session. Check your connection and try again.
        </p>
        <Button className="mt-5" size="sm" variant="outline" onClick={onRetry}>
          <IconRefresh className="size-4" /> Try again
        </Button>
      </div>
    </main>
  );
}

export default function Home() {
  const auth = useSession();
  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: () => api<Project[]>("/api/projects"),
    enabled: auth.status === "signed-in",
    retry: false,
  });
  const sessionsQuery = useInfiniteQuery({
    queryKey: ["sessions"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api<Page<Session>>(pageUrl("/api/sessions", pageParam), { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: auth.status === "signed-in",
    retry: false,
  });
  const projects = projectsQuery.data ?? EMPTY_PROJECTS;
  const sessions = sessionsQuery.data?.pages[0]?.items ?? EMPTY_SESSIONS;
  const loading =
    auth.status === "signed-in" && (projectsQuery.isPending || sessionsQuery.isPending);
  const hasWorkspaceData = projectsQuery.data !== undefined || sessionsQuery.data !== undefined;
  const workspaceError = projectsQuery.error || sessionsQuery.error;
  const recent = sessions.slice(0, 5);

  if (auth.status === "checking") return <AuthChecking />;
  if (auth.status === "unavailable") {
    return <AuthUnavailable onRetry={() => void auth.refetch()} />;
  }
  if (auth.status === "signed-out") redirect("/home/login");

  if ((projectsQuery.isError || sessionsQuery.isError) && !hasWorkspaceData) {
    return (
      <PageShell header={<PageHeader title="Home" />}>
        <PageContainer size="wide" className="py-8">
          <ApiErrorState
            error={workspaceError}
            title="Your workspace could not be loaded"
            description="The API is unavailable or the request failed. Retry before starting another task."
            onRetry={() => {
              void projectsQuery.refetch();
              void sessionsQuery.refetch();
            }}
          />
        </PageContainer>
      </PageShell>
    );
  }

  return (
    <PageShell header={<PageHeader title="Home" />}>
      <PageContainer size="wide" className="py-8">
        {(projectsQuery.isError || sessionsQuery.isError) && (
          <ApiErrorState
            error={workspaceError}
            title="Workspace data could not be refreshed"
            description="The last loaded data is shown. Retry before starting another task."
            onRetry={() => {
              void projectsQuery.refetch();
              void sessionsQuery.refetch();
            }}
            className="mb-6"
          />
        )}
        <TaskForm projects={projects} />

        <div className="mt-8">
          <h2 className="text-xs font-medium text-muted-foreground">Recent</h2>
          {loading ? (
            <div className="mt-3 divide-y rounded-lg border">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center justify-between p-4">
                  <div className="space-y-2">
                    <Skeleton className="h-3 w-40" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <Skeleton className="h-3 w-16" />
                </div>
              ))}
            </div>
          ) : recent.length === 0 ? (
            <div className="mt-3 rounded-lg border">
              <EmptyState
                icon={<IconTerminal className="size-4" />}
                title="No sessions yet"
                description="Run your first task above."
              />
            </div>
          ) : (
            <div className="mt-3 divide-y overflow-hidden rounded-lg border">
              {recent.map((s) => (
                <SessionSummary
                  key={s.id}
                  href={`/home/s/${s.id}`}
                  showRepo
                  session={{ ...s, repo: s.project?.repo }}
                />
              ))}
            </div>
          )}
        </div>
      </PageContainer>
    </PageShell>
  );
}
