"use client";

import { File as CodeFile } from "@pierre/diffs/react";
import { FileTree, useFileTree, useFileTreeSelection } from "@pierre/trees/react";
import { FileCode, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError } from "@/lib/api";

export default function FilesTab({
  sessionId,
  sandboxId,
  available,
  onReconnect,
}: {
  sessionId: string;
  sandboxId: string;
  available: boolean;
  onReconnect: () => void;
}) {
  const [paths, setPaths] = useState<string[]>([]);
  const [pathsTruncated, setPathsTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const { model } = useFileTree({ paths: [], search: true, density: "compact" });
  const selection = useFileTreeSelection(model);
  const selectedPath = selection[0];
  const filePath = selectedPath && paths.includes(selectedPath) ? selectedPath : "";

  const readPaths = useCallback(async () => {
    setLoading(true);
    setListError("");
    try {
      const data = await api<{ paths?: string[]; truncated?: boolean }>(
        `/api/sessions/${sessionId}/files`,
        undefined,
        60_000,
      );
      setPaths(Array.isArray(data.paths) ? data.paths : []);
      setPathsTruncated(Boolean(data.truncated));
    } catch (error) {
      setListError(error instanceof ApiError ? error.message : "Could not list workspace files.");
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    model.resetPaths(paths);
  }, [model, paths]);

  useEffect(() => {
    if (!available) return;
    const timer = window.setTimeout(() => void readPaths(), 0);
    return () => window.clearTimeout(timer);
  }, [available, sandboxId, readPaths]);

  if (!available) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
        <p className="text-xs text-muted-foreground">Files need a running sandbox.</p>
        <Button size="xs" variant="outline" onClick={onReconnect}>
          Reconnect sandbox
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-2 py-1">
        <h2 className="px-1 text-xs font-medium">Workspace</h2>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Refresh files"
          title="Refresh files"
          disabled={loading}
          onClick={() => void readPaths()}
        >
          <RefreshCw aria-hidden="true" className={loading ? "motion-safe:animate-spin" : ""} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto" aria-busy={loading}>
        {paths.length > 0 && <FileTree model={model} className="app-file-tree px-1 py-1" />}
        {(listError || paths.length === 0) && (
          <p
            role={listError ? "alert" : "status"}
            className="px-3 py-2 text-xs text-muted-foreground"
          >
            {listError || (loading ? "Loading files…" : "No files found.")}
          </p>
        )}
      </div>
      {pathsTruncated && (
        <p className="border-t border-border px-3 py-1 text-xs text-muted-foreground">
          Showing first {paths.length.toLocaleString()} files
        </p>
      )}
      {filePath && (
        <FilePreview
          key={filePath}
          sessionId={sessionId}
          path={filePath}
          onClose={() => {
            for (const path of selection) model.getItem(path)?.deselect();
          }}
        />
      )}
    </div>
  );
}

function FilePreview({
  sessionId,
  path,
  onClose,
}: {
  sessionId: string;
  path: string;
  onClose: () => void;
}) {
  const [file, setFile] = useState<{ path?: string; content?: string; truncated?: boolean }>();
  const [error, setError] = useState("");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const displayPath = file?.path || path;

  useEffect(() => {
    const controller = new AbortController();
    api<NonNullable<typeof file>>(
      `/api/sessions/${sessionId}/file?path=${encodeURIComponent(path)}`,
      { signal: controller.signal },
      60_000,
    ).then(
      (data) => {
        if (!controller.signal.aborted) setFile(data ?? {});
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setError(error instanceof ApiError ? error.message : "Could not open file.");
        }
      },
    );
    return () => controller.abort();
  }, [sessionId, path]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        initialFocus={titleRef}
        className="h-[min(34rem,calc(100dvh-2rem))] max-w-3xl gap-0 overflow-hidden bg-background p-0 shadow-xl [&_[data-slot=dialog-close]]:top-1.5 [&_[data-slot=dialog-close]]:right-2"
      >
        <header className="flex h-10 min-w-0 shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-3 pr-11">
          <FileCode aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <DialogTitle
            ref={titleRef}
            tabIndex={-1}
            className="truncate font-mono text-xs font-medium outline-none"
            title={displayPath}
          >
            {displayPath}
          </DialogTitle>
        </header>
        {file?.truncated && (
          <p className="border-b border-border px-3 py-1 text-xs text-muted-foreground">
            Preview truncated
          </p>
        )}
        <div className="min-h-0 min-w-0 flex-1 overflow-auto" aria-busy={!file && !error}>
          {file?.content ? (
            <CodeFile
              file={{ name: displayPath, contents: file.content }}
              options={{
                theme: { dark: "pierre-dark", light: "pierre-light" },
                disableFileHeader: true,
                overflow: "scroll",
              }}
              className="block py-1 [--diffs-bg-context-override:var(--background)] [--diffs-bg-context-gutter-override:var(--background)]"
            />
          ) : (
            <p role={error ? "alert" : "status"} className="p-3 text-xs text-muted-foreground">
              {error || (file ? "Empty file" : "Loading file…")}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
