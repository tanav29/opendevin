"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getPreviewSignal, subscribePreview } from "./preview-signal";
import { toast } from "sonner";

export default function PreviewTab({
  sessionId,
  available,
  onReconnect,
  defaultPort,
}: {
  sessionId: string;
  available: boolean;
  onReconnect: () => void;
  defaultPort?: number;
}) {
  const [initialPreview] = useState(() => {
    const pending = getPreviewSignal();
    return pending?.sessionId === sessionId ? pending : null;
  });
  const [port, setPort] = useState<string | null>(
    initialPreview ? String(initialPreview.port) : null,
  );
  const [path, setPath] = useState("/");
  const [url, setUrl] = useState(initialPreview?.url ?? "");
  const [resolving, setResolving] = useState(false);
  const [copied, setCopied] = useState(false);
  const effectivePort = port ?? (defaultPort ? String(defaultPort) : "3000");

  useEffect(
    () =>
      subscribePreview((next) => {
        if (next.sessionId !== sessionId) return;
        setPort(String(next.port));
        setUrl(next.url);
      }),
    [sessionId],
  );

  async function resolve() {
    setResolving(true);
    try {
      const data = await api<{ url?: string }>(
        `/api/sessions/${sessionId}/preview?port=${encodeURIComponent(effectivePort)}&path=${encodeURIComponent(path || "/")}`,
      );
      if (!data.url) {
        toast.error("Preview unavailable.");
        setUrl("");
        return;
      }
      setUrl(data.url);
    } catch (e) {
      // The backend only resolves URLs that actually serve, so a failure here
      // means nothing listens on this port — drop the stale iframe, if any.
      setUrl("");
      toast.error(e instanceof Error ? e.message : "Preview unavailable.");
    } finally {
      setResolving(false);
    }
  }

  function copyUrl() {
    if (!url) return;
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  }

  if (!available) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm font-medium">Preview unavailable</p>
        <p className="max-w-60 text-[13px] text-muted-foreground">
          The sandbox is not running, so no dev server can be reached.
        </p>
        <button
          onClick={onReconnect}
          className="rounded-md bg-foreground px-3 py-1.5 text-xs font-medium text-background"
        >
          Reconnect sandbox
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 border-b border-border p-2">
        <Input
          value={effectivePort}
          onChange={(e) => setPort(e.target.value)}
          placeholder="3000"
          inputMode="numeric"
          className="w-16 font-mono text-xs h-7"
        />
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/"
          className="min-w-0 flex-1 font-mono text-xs h-7"
        />
        <Button onClick={() => void resolve()} disabled={resolving} size="sm">
          {url ? "Reload" : resolving ? "…" : "Open"}
        </Button>
      </div>
      {url && (
        <div className="flex items-center gap-1 border-b border-border px-2 py-1">
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
            {url}
          </span>
          <Button variant="ghost" size="xs" onClick={copyUrl}>
            {copied ? "Copied" : "Copy"}
          </Button>
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 rounded-md px-1.5 py-1 text-xs font-medium text-primary hover:underline"
          >
            Open ↗
          </a>
        </div>
      )}
      {url ? (
        <>
          <iframe
            key={url}
            title="Sandbox preview"
            src={url}
            className="min-h-0 flex-1"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
          <p className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
            Blank here but the site works via Open ↗? The app blocks iframe embedding — use the
            external link.
          </p>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <p className="text-sm font-medium">No preview loaded</p>
          <p className="max-w-64 text-[13px] text-muted-foreground">
            Start a dev server in the terminal, via the agent, or with Run dev, then open the
            port above. The preview appears only once something actually serves that port.
          </p>
        </div>
      )}
    </div>
  );
}
