"use client";

type PreviewSignal = { sessionId: string; url: string; port: number };

let signal: PreviewSignal | null = null;
const listeners = new Set<(signal: PreviewSignal) => void>();

export function emitPreview(sessionId: string, url: string, port: number) {
  signal = { sessionId, url, port };
  for (const listener of listeners) listener(signal);
}

export function getPreviewSignal() {
  return signal;
}

export function subscribePreview(listener: (signal: PreviewSignal) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
