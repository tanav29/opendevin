"use client";

import { FileDiff } from "@pierre/diffs/react";
import { parsePatchFiles, type FileDiffOptions, type FileDiffMetadata } from "@pierre/diffs";
import {
  ArrowUpRight,
  ChevronRight,
  Download,
  GitBranch,
  GitPullRequest,
  Pencil,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ui/confirm";
import { downloadPatch } from "./lib";

export default function ChangesTab({
  sessionId,
  sandboxId,
  available,
  active,
  defaultTitle,
  onReconnect,
  onCommitted,
}: {
  sessionId: string;
  sandboxId: string;
  available: boolean;
  active: boolean;
  defaultTitle: string;
  onReconnect: () => void;
  onCommitted?: () => void;
}) {
  const confirm = useConfirm();
  const [diff, setDiff] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [persisted, setPersisted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [workspaceDiff, setWorkspaceDiff] = useState<string | null>(null);
  const [branchDiff, setBranchDiff] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);
  const [createdPr, setCreatedPr] = useState<{ url: string; number: number } | null>(null);
  const [editingBranch, setEditingBranch] = useState(false);
  const [branchName, setBranchName] = useState("");
  const [branchToRename, setBranchToRename] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [reverting, setReverting] = useState("");
  const [git, setGit] = useState<{
    branch: string;
    files: { path: string; staged: string; unstaged: string }[];
    workspaceError: string;
    pullRequests: {
      number: number;
      title: string;
      url: string;
      state: string;
      author: string | null;
      createdAt: string | null;
      additions: number | null;
      deletions: number | null;
    }[];
    pullRequestError: string;
  } | null>(null);
  const [gitError, setGitError] = useState("");
  const gitRequest = useRef(0);
  const readGit = useCallback(async () => {
    const request = ++gitRequest.current;
    try {
      const data = await api<NonNullable<typeof git>>(
        `/api/sessions/${sessionId}/git`,
        undefined,
        60_000,
      );
      if (request !== gitRequest.current) return;
      setGit(data);
      setGitError("");
    } catch (error) {
      if (request === gitRequest.current)
        setGitError(error instanceof Error ? error.message : "Could not load Git details.");
    }
  }, [sessionId]);

  type DiffPayload = {
    diff?: string;
    workspaceDiff?: string;
    branchDiff?: string;
    truncated?: boolean;
    persisted?: boolean;
    error?: string;
  };

  const readDiff = useCallback(async (): Promise<{ ok: boolean; payload: DiffPayload }> => {
    if (!sessionId) return { ok: false, payload: { error: "" } };
    try {
      const payload = await api<DiffPayload>(
        `/api/sessions/${sessionId}/diff${available ? "" : "?saved=1"}`,
        undefined,
        60_000,
      );
      return { ok: true, payload };
    } catch (error) {
      return {
        ok: false,
        payload: { error: error instanceof Error ? error.message : "Changes unavailable. Retry." },
      };
    }
  }, [available, sessionId]);

  const applyDiff = useCallback(({ ok, payload }: { ok: boolean; payload: DiffPayload }) => {
    if (!ok) {
      toast.error(payload.error || "Changes unavailable.");
    } else {
      // Keep the last diff readable: only overwrite on success.
      setDiff(payload.diff ?? "");
      setWorkspaceDiff(payload.workspaceDiff ?? null);
      setBranchDiff(payload.branchDiff ?? null);
      setTruncated(Boolean(payload.truncated));
      setPersisted(Boolean(payload.persisted));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!sessionId || !active) return;
    let cancelled = false;
    void readDiff().then((result) => {
      if (!cancelled) applyDiff(result);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId, active, readDiff, applyDiff]);

  useEffect(() => {
    if (active && available) void readGit();
  }, [active, available, sandboxId, readGit]);

  function refresh() {
    setLoading(true);
    void readDiff().then(applyDiff);
    if (available) void readGit();
  }

  async function renameBranch(event: React.FormEvent) {
    event.preventDefault();
    if (renaming || committing || creatingPr) return;
    setRenaming(true);
    try {
      const { branch } = await api<{ branch: string }>(`/api/sessions/${sessionId}/branch`, {
        method: "POST",
        body: JSON.stringify({ branch: branchName, expectedBranch: branchToRename }),
      });
      setGit(
        (current) => current && { ...current, branch, pullRequests: [], pullRequestError: "" },
      );
      setCreatedPr(null);
      setEditingBranch(false);
      void readGit();
      toast.success("Branch renamed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not rename branch.");
    } finally {
      setRenaming(false);
    }
  }

  const diffOptions = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      theme: { dark: "pierre-dark", light: "pierre-light" },
      diffStyle: "unified",
      hunkSeparators: "line-info",
      lineDiffType: "word-alt",
      overflow: "scroll",
      disableFileHeader: true,
    }),
    [],
  );
  const parsedFiles = useMemo<FileDiffMetadata[]>(() => {
    if (!diff) return [];
    try {
      return parsePatchFiles(diff).flatMap((patch) => patch.files);
    } catch {
      return [];
    }
  }, [diff]);

  function downloadCurrentPatch() {
    if (!diff) return;
    downloadPatch(diff, `session-${sessionId.slice(-8)}.patch`);
  }

  async function revertFile(path: string) {
    const confirmed = await confirm({
      title: `Revert ${path}?`,
      description:
        "This discards tracked edits and removes the untracked file. The change cannot be recovered from the workspace.",
      confirmLabel: "Revert file",
      destructive: true,
    });
    if (!confirmed) return;
    setReverting(path);
    try {
      await api(`/api/sessions/${sessionId}/revert`, {
        method: "POST",
        body: JSON.stringify({ path }),
      });
      refresh();
    } catch {
      toast.error("Could not revert: server unreachable.");
    } finally {
      setReverting("");
    }
  }

  const includedFiles = (git?.files || []).filter(
    (file) => !selectedFiles.length || selectedFiles.includes(file.path),
  );
  async function commit() {
    if (committing || creatingPr || !available) return;
    setCommitting(true);
    try {
      const metadata = await api<{ message: string }>(
        `/api/sessions/${sessionId}/publish-metadata`,
        { method: "POST", body: JSON.stringify({ files: selectedFiles }) },
        180_000,
      );
      const message = metadata.message
        .replace(/\p{Cc}+/gu, " ")
        .trim()
        .slice(0, 200);
      if (!message) throw new Error("Could not generate a commit message. Try again.");
      const data = await api<{
        branch?: string;
        sourceBranch?: string;
        destinationBranch?: string;
        repo?: string;
        changedFileCount?: number;
        message?: string;
      }>(
        `/api/sessions/${sessionId}/commit`,
        {
          method: "POST",
          body: JSON.stringify({
            files: selectedFiles,
            confirmUntracked: true,
            message,
          }),
        },
        180_000,
      );
      const target = data.destinationBranch || data.branch || "the generated session branch";
      const result = `Pushed ${data.changedFileCount ?? includedFiles.length} files to ${target}`;
      toast.success(result);
      setSelectedFiles([]);
      refresh();
      onCommitted?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Commit failed.";
      toast.error(message);
      refresh();
    } finally {
      setCommitting(false);
    }
  }

  async function createPullRequest() {
    if (creatingPr || committing || !available) return;
    setCreatingPr(true);
    try {
      const endpoint = "/api/sessions/" + sessionId;
      const { base } = await api<{ base: string }>(endpoint + "/publish-base").catch(() => {
        throw new Error("Could not load the default branch. Try again.");
      });
      const details = await api<{ message: string; title: string; body: string }>(
        endpoint + "/publish-metadata",
        { method: "POST" },
        180_000,
      ).catch(() => null);
      const singleLine = (value: string) => value.replace(/\p{Cc}+/gu, " ").trim();
      const title = (
        singleLine(details?.title ?? "") ||
        singleLine(defaultTitle) ||
        "Update workspace"
      ).slice(0, 250);
      const commitMessage = (singleLine(details?.message ?? "") || title).slice(0, 200);
      try {
        await api(
          `/api/sessions/${sessionId}/commit`,
          {
            method: "POST",
            body: JSON.stringify({
              files: selectedFiles,
              confirmUntracked: true,
              forPullRequest: true,
              base,
              message: commitMessage,
            }),
          },
          180_000,
        );
        setSelectedFiles([]);
        onCommitted?.();
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("Nothing to commit")) throw error;
      }
      const result = await api<{ url: string; number: number }>(
        `/api/sessions/${sessionId}/pull-request`,
        {
          method: "POST",
          body: JSON.stringify({ title, body: details?.body ?? "", base }),
        },
      );
      setCreatedPr(result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create pull request.");
    } finally {
      refresh();
      setCreatingPr(false);
    }
  }

  const workspaceFiles = available ? (git?.files ?? []) : [];
  const fileStatuses = new Map(workspaceFiles.map((file) => [file.path, file]));
  const patchesByPath = new Map<string, FileDiffMetadata[]>();
  for (const patch of parsedFiles) {
    const patches = patchesByPath.get(patch.name);
    if (patches) patches.push(patch);
    else patchesByPath.set(patch.name, [patch]);
  }
  const paths = [...new Set([...fileStatuses.keys(), ...patchesByPath.keys()])];
  const makeGroup = (label: string, value: string, workspace: boolean) => {
    const patches = new Map<string, FileDiffMetadata[]>();
    try {
      for (const patch of parsePatchFiles(value).flatMap((item) => item.files)) {
        patches.set(patch.name, [...(patches.get(patch.name) ?? []), patch]);
      }
    } catch {
      /* The raw patch remains available below. */
    }
    return {
      label,
      workspace,
      patches,
      paths: [...new Set([...(workspace ? fileStatuses.keys() : []), ...patches.keys()])],
    };
  };
  const diffGroups =
    workspaceDiff !== null && branchDiff !== null
      ? [
          makeGroup("Uncommitted changes", workspaceDiff, true),
          makeGroup("Branch changes", branchDiff, false),
        ]
      : [makeGroup("Saved changes", diff ?? "", true)];
  const pullRequest = git?.pullRequests.find((pr) => pr.state === "open") ?? createdPr;
  const pullRequestDetails = git?.pullRequests.find((pr) => pr.number === pullRequest?.number);
  const publishing = committing || creatingPr;
  const branchLabel = available
    ? git?.branch || (git && !git.workspaceError ? "Detached HEAD" : "Git")
    : "Git";
  const canPublish =
    available && git && !git.workspaceError && !publishing && !renaming && !reverting;

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-muted/30 px-3 py-2">
        <GitBranch className="ml-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        {editingBranch && available ? (
          <form onSubmit={renameBranch} className="flex min-w-0 flex-1 items-center gap-1">
            <input
              aria-label="Branch name"
              value={branchName}
              onChange={(event) => setBranchName(event.target.value)}
              autoFocus
              className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-xs"
            />
            <Button type="submit" size="xs" disabled={renaming || publishing || !branchName.trim()}>
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setEditingBranch(false)}
              disabled={renaming}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <>
            <span
              className="min-w-0 flex-1 truncate font-mono text-xs font-medium"
              title={branchLabel}
            >
              {branchLabel}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!available || !git?.branch || publishing}
              aria-label="Rename branch"
              title="Rename branch"
              onClick={() => {
                setBranchName(git?.branch || "");
                setBranchToRename(git?.branch || "");
                setEditingBranch(true);
              }}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={refresh}
          disabled={loading || publishing}
          aria-label="Refresh Git changes"
          title="Refresh"
          className="text-muted-foreground"
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={downloadCurrentPatch}
          disabled={!diff}
          aria-label="Download patch"
          title="Download patch"
          className="text-muted-foreground"
        >
          <Download className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto text-xs">
        {(!available || (persisted && diff) || truncated) && (
          <p className="border-b border-border bg-muted/50 px-3 py-2 text-muted-foreground">
            {persisted && diff
              ? "Showing saved changes."
              : !available
                ? "Sandbox unavailable."
                : ""}
            {truncated && " Diff truncated."}
            {!available && (
              <>
                {" "}
                <button onClick={onReconnect} className="underline underline-offset-2">
                  Reconnect
                </button>
              </>
            )}
          </p>
        )}
        <section aria-label="Changed files">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 px-3 py-1">
            <h3 className="font-medium">
              Changes{" "}
              <span className="ml-1 text-muted-foreground tabular-nums">{paths.length || ""}</span>
            </h3>
            {workspaceFiles.length > 0 && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <span>
                  {selectedFiles.length ? selectedFiles.length + " selected" : "All files included"}
                </span>
                {selectedFiles.length > 0 && (
                  <button
                    type="button"
                    disabled={publishing}
                    className="underline underline-offset-2 hover:text-foreground"
                    onClick={() => setSelectedFiles([])}
                  >
                    Clear selection
                  </button>
                )}
              </div>
            )}
          </div>
          {available && (gitError || git?.workspaceError) && (
            <p role="status" className="px-3 py-2 text-muted-foreground">
              {gitError || git?.workspaceError}
              {git?.workspaceError && (
                <>
                  {" "}
                  <button onClick={onReconnect} className="underline underline-offset-2">
                    Reconnect
                  </button>
                </>
              )}
            </p>
          )}
          {((loading && diff === null) || (available && !git && !gitError)) && (
            <p role="status" className="px-3 py-2 text-muted-foreground">
              Loading changes…
            </p>
          )}
          {!loading && diff === null && (
            <p className="px-3 py-2 text-muted-foreground">
              Could not load the diff. Try refreshing.
            </p>
          )}
          {diff === "" && paths.length === 0 && (!available || (git && !git.workspaceError)) && (
            <p className="px-3 pt-1 pb-3 text-muted-foreground">
              {persisted ? "No saved changes." : "No changes."}
            </p>
          )}
          {diffGroups.map((group) => (
            <div
              key={group.label}
              className="mx-3 my-3 overflow-hidden rounded-lg border border-border"
            >
              <h4 className="flex items-center justify-between bg-muted/40 px-3 py-2 font-medium">
                <span>{group.label}</span>
                <span className="text-muted-foreground tabular-nums">{group.paths.length}</span>
              </h4>
              {group.paths.length > 0 && (
                <ul
                  className="divide-y divide-border border-t border-border"
                  aria-label={group.label}
                >
                  {group.paths.map((path) => {
                    const file = group.workspace ? fileStatuses.get(path) : undefined;
                    const patches = group.patches.get(path);
                    const status =
                      file?.unstaged === "?"
                        ? "New"
                        : [file?.staged, file?.unstaged].filter(Boolean).join(" / ");
                    const fileLabel = (
                      <>
                        <span className="min-w-0 flex-1 truncate font-mono" title={path}>
                          {path}
                        </span>
                        {status && (
                          <span
                            className="shrink-0 text-[11px] text-muted-foreground"
                            title={
                              file?.unstaged === "?"
                                ? "Untracked"
                                : "Staged: " +
                                  (file?.staged || "none") +
                                  ", unstaged: " +
                                  (file?.unstaged || "none")
                            }
                          >
                            {status}
                          </span>
                        )}
                      </>
                    );
                    return (
                      <li key={path} className="relative">
                        {file && !persisted && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="absolute top-1 right-2 z-10 text-muted-foreground hover:text-destructive"
                            aria-label={`Revert ${path}`}
                            title={`Revert ${path}`}
                            disabled={!!reverting || publishing}
                            onClick={() => void revertFile(path)}
                          >
                            <RotateCcw className="size-3.5" aria-hidden="true" />
                          </Button>
                        )}
                        {file && (
                          <label className="absolute top-0 left-1.5 z-10 flex size-7 cursor-pointer items-center justify-center rounded hover:bg-muted">
                            <Checkbox
                              checked={selectedFiles.includes(path)}
                              disabled={publishing}
                              onCheckedChange={(checked) => {
                                setSelectedFiles((current) =>
                                  checked
                                    ? [...current, path]
                                    : current.filter((selected) => selected !== path),
                                );
                              }}
                              aria-label={"Select " + path}
                            />
                          </label>
                        )}
                        {patches ? (
                          <details className="group/file">
                            <summary
                              className={
                                "flex min-h-9 cursor-pointer list-none items-center gap-1.5 hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden " +
                                (file ? "pl-9 pr-10" : "px-3")
                              }
                            >
                              <ChevronRight
                                className="size-3 shrink-0 text-muted-foreground group-open/file:rotate-90"
                                aria-hidden="true"
                              />
                              {fileLabel}
                            </summary>
                            <div className="min-w-0 overflow-x-auto border-t border-border">
                              {patches.map((patch, index) => (
                                <FileDiff
                                  key={index}
                                  fileDiff={patch}
                                  options={diffOptions}
                                  className="w-full [--diffs-font-size:11px]"
                                />
                              ))}
                            </div>
                          </details>
                        ) : (
                          <div className="flex min-h-9 items-center gap-2 pr-10 pl-9">
                            {fileLabel}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
          {diff && parsedFiles.length === 0 && (
            <details className="border-t border-border px-3 py-2">
              <summary className="cursor-pointer">Raw patch</summary>
              <pre className="mt-2 overflow-x-auto bg-muted p-2 font-mono text-[11px]">
                {diff.slice(0, 20000)}
              </pre>
            </details>
          )}
        </section>
        {available && git && (
          <section
            aria-label="Publish changes"
            className="space-y-2 border-t border-border px-3 py-2.5"
          >
            {workspaceFiles.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                type="button"
                disabled={!canPublish}
                onClick={() => void commit()}
              >
                {committing ? "Generating message and pushing?" : "Commit & push"}
              </Button>
            )}
            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-center gap-2">
                <GitPullRequest
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="flex-1 font-medium">Pull request</span>
                {pullRequest ? (
                  <a
                    href={pullRequest.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    Open <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </a>
                ) : (
                  <Button
                    size="sm"
                    type="button"
                    disabled={!canPublish}
                    onClick={() => void createPullRequest()}
                  >
                    {creatingPr ? "Creating PR?" : "Create PR"}
                  </Button>
                )}
              </div>
              {pullRequest && (
                <div className="mt-3 space-y-1.5">
                  <p className="break-words font-medium">
                    {pullRequestDetails?.title || `Pull request #${pullRequest.number}`}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                    <span>#{pullRequest.number}</span>
                    {pullRequestDetails?.author && <span>by {pullRequestDetails.author}</span>}
                    {pullRequestDetails?.createdAt && (
                      <time dateTime={pullRequestDetails.createdAt}>
                        {new Date(pullRequestDetails.createdAt).toLocaleDateString(undefined, {
                          year: "numeric",
                          month: "short",
                          day: "numeric",
                        })}
                      </time>
                    )}
                    {pullRequestDetails?.additions != null && (
                      <span className="font-mono text-green-700 dark:text-green-400">
                        +{pullRequestDetails.additions}
                      </span>
                    )}
                    {pullRequestDetails?.deletions != null && (
                      <span className="font-mono text-red-700 dark:text-red-400">
                        ?{pullRequestDetails.deletions}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
            {git.pullRequestError && !createdPr && (
              <p className="text-muted-foreground">{git.pullRequestError}</p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
