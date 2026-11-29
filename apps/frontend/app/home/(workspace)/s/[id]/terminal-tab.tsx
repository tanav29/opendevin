"use client";

import type { CommandHandle, Sandbox } from "e2b";
import { useEffect, useRef, useState } from "react";
import { api, isApiError } from "@/lib/api";

type TerminalConnection = ConstructorParameters<typeof Sandbox>[0] & { cwd: string };
const connecting = "Connecting to terminal…";

export default function TerminalTab({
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
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState(connecting);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const element = containerRef.current;
    if (!available || !element) return;
    const controller = new AbortController();
    const { signal } = controller;
    const storageKey = "opendevin:terminal:" + sessionId + ":" + sandboxId;
    let started = false;
    let fitTerminal: (() => void) | undefined;
    let resizeFrame: number | undefined;
    let dispose: (() => void) | undefined;
    setStatus(connecting);

    async function start(element: HTMLDivElement) {
      try {
        const [{ Terminal }, { FitAddon }, { Sandbox, NotFoundError }, { cwd, ...credentials }] =
          await Promise.all([
            import("@xterm/xterm"),
            import("@xterm/addon-fit"),
            import("e2b"),
            api<TerminalConnection>(
              "/api/sessions/" + encodeURIComponent(sessionId) + "/terminal",
              {
                method: "POST",
                body: JSON.stringify({ sandboxId }),
                signal,
              },
            ),
            document.fonts.ready,
          ]);
        if (signal.aborted) return;
        const terminal = new Terminal({
          cursorBlink: true,
          disableStdin: true,
          fontSize: 12,
          fontFamily: getComputedStyle(element).getPropertyValue("--font-geist-mono"),
        });
        const fit = new FitAddon();
        let handle: CommandHandle | undefined;
        dispose = () => {
          void handle?.disconnect().catch(() => {});
          terminal.dispose();
        };
        terminal.loadAddon(fit);
        terminal.open(element);
        fitTerminal = () => fit.fit();
        if (element.clientWidth && element.clientHeight) fitTerminal();

        // The dashboard uses this constructor to connect only to envd.
        const sandbox = new Sandbox(credentials);
        let pendingInput = "";
        let resizePending = false;
        let sending = false;
        const encoder = new TextEncoder();

        async function flush() {
          if (signal.aborted || !handle || sending || (!pendingInput && !resizePending)) return;
          const { pid } = handle;
          const data = pendingInput ? encoder.encode(pendingInput) : undefined;
          const size = resizePending ? { cols: terminal.cols, rows: terminal.rows } : undefined;
          pendingInput = "";
          resizePending = false;
          sending = true;
          try {
            if (size) await sandbox.pty.resize(pid, size, { signal });
            for (let offset = 0; data && offset < data.length; offset += 16_384) {
              await sandbox.pty.sendInput(pid, data.subarray(offset, offset + 16_384), { signal });
            }
          } catch {
            pendingInput = "";
            if (!signal.aborted && handle) setStatus("Terminal input could not be sent.");
          } finally {
            sending = false;
            void flush();
          }
        }

        async function open() {
          try {
            const options = {
              timeoutMs: 0,
              signal,
              onData: (bytes: Uint8Array) => {
                if (!signal.aborted) terminal.write(bytes);
              },
            };
            const pid = Number(sessionStorage.getItem(storageKey));
            let pty: CommandHandle | undefined;
            if (pid) {
              try {
                pty = await sandbox.pty.connect(pid, options);
              } catch (error) {
                if (!(error instanceof NotFoundError)) throw error;
              }
            }
            if (signal.aborted) {
              await pty?.disconnect();
              return;
            }
            let initialSize: { cols: number; rows: number } | undefined;
            if (!pty) {
              initialSize = { cols: terminal.cols, rows: terminal.rows };
              pty = await sandbox.pty.create({ ...options, cwd, ...initialSize });
            }
            if (signal.aborted) {
              await pty.disconnect();
              return;
            }
            handle = pty;
            sessionStorage.setItem(storageKey, String(pty.pid));
            terminal.options.disableStdin = false;
            setStatus("");
            resizePending =
              !initialSize ||
              initialSize.cols !== terminal.cols ||
              initialSize.rows !== terminal.rows;
            void flush();

            function onEnd() {
              if (signal.aborted || !handle) return;
              const exited = handle.exitCode !== undefined;
              handle = undefined;
              terminal.options.disableStdin = true;
              if (exited) sessionStorage.removeItem(storageKey);
              setStatus(exited ? "Terminal shell exited." : "Terminal connection lost.");
            }
            void pty.wait().then(onEnd, onEnd);
          } catch (error) {
            if (!signal.aborted) {
              setStatus(isApiError(error) ? error.message : "Terminal could not connect to E2B.");
            }
          }
        }

        terminal.onData((data) => {
          if (!handle) return;
          pendingInput += data;
          void flush();
        });
        terminal.onResize(() => {
          resizePending = true;
          void flush();
        });
        await open();
      } catch (error) {
        if (!signal.aborted) {
          fitTerminal = undefined;
          dispose?.();
          dispose = undefined;
          setStatus(isApiError(error) ? error.message : "Terminal could not start.");
        }
      }
    }

    const resize = () => {
      if (!element.clientWidth || !element.clientHeight) return;
      if (!started) {
        started = true;
        void start(element);
      } else {
        fitTerminal?.();
      }
    };
    const observer = new ResizeObserver(() => {
      if (resizeFrame !== undefined) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = undefined;
        resize();
      });
    });
    observer.observe(element);
    resize();

    return () => {
      controller.abort();
      observer.disconnect();
      if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame);
      dispose?.();
    };
  }, [sessionId, sandboxId, available, retry]);

  if (!available) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm font-medium">Terminal unavailable</p>
        <p className="max-w-60 text-[13px] text-muted-foreground">
          The sandbox is not running, so there is no shell to attach to.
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
    <div className="flex h-full flex-col overflow-hidden">
      {status && (
        <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {status}{" "}
          {status !== connecting && (
            <button onClick={() => setRetry((count) => count + 1)} className="underline">
              Retry terminal
            </button>
          )}
        </p>
      )}
      <div ref={containerRef} className="min-h-0 flex-1" />
    </div>
  );
}
