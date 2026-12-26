"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { IconTerminal } from "@tabler/icons-react";

import { PageContainer } from "@/components/layout/page-shell";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import TaskForm from "@/components/task-form";
import { ApiErrorState } from "@/components/api-error-state";
import { api } from "@/lib/api";
import { pageUrl, type Page } from "@/lib/page";
import { SessionSummary } from "@/components/session-summary";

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

export default function Home() {
  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: () => api<Project[]>("/api/projects"),
    retry: false,
  });
  const sessionsQuery = useInfiniteQuery({
    queryKey: ["sessions"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api<Page<Session>>(pageUrl("/api/sessions", pageParam), { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const projects = projectsQuery.data ?? EMPTY_PROJECTS;
  const sessions = sessionsQuery.data?.pages[0]?.items ?? EMPTY_SESSIONS;
  const loading = projectsQuery.isPending || sessionsQuery.isPending;
  const hasWorkspaceData = projectsQuery.data !== undefined || sessionsQuery.data !== undefined;
  const workspaceError = projectsQuery.error || sessionsQuery.error;
  const recent = sessions.slice(0, 5);

  if ((projectsQuery.isError || sessionsQuery.isError) && !hasWorkspaceData) {
    return (
      <>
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
      </>
    );
  }

  return (
    <>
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
    </>
  );
}
