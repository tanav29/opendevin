import { stripVTControlCharacters } from "node:util";
import type { CommandOutput } from "./sandbox-command.js";

// Keep both the command setup and the final error/summary when output is large.
export function truncateOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = "\n... [output truncated] ...\n";
  const head = Math.floor((maxChars - marker.length) / 2);
  return text.slice(0, head) + marker + text.slice(-(maxChars - marker.length - head));
}

// Redact common credential forms and known project secrets before output is stored or sent.
export function redactToolOutput(text: string, secrets: string[] = []): string {
  let safe = text;
  for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) {
    safe = safe.split(secret).join("[redacted]");
  }
  return safe
    .replace(
      /-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/g,
      "[redacted private key]",
    )
    .replace(/Bearer [^\s"']+/gi, "Bearer [redacted]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(
      /\b(gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{12,})\b/g,
      "[redacted]",
    )
    .replace(
      /((?:api[_-]?key|token|secret|password|credential)[\w-]*["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,
      "$1[redacted]",
    );
}

export function commandOutputTail(maxChars: number, secrets: string[] = []) {
  // Process complete lines so a credential split between chunks stays together.
  const maxLineChars = 12_000;
  const secretLines = secrets.flatMap((secret) => secret.split(/\r?\n/));
  const lineState = () => ({ pending: "", overflow: false, privateKey: false });
  const streams = { stdout: lineState(), stderr: lineState() };
  let tail = "";
  let truncated = false;
  const marker = "[earlier output truncated]\n";

  const append: CommandOutput = (stream, text) => {
    const state = streams[stream];
    const lines = text.split("\n");
    state.pending += lines[0];
    for (let i = 1; i < lines.length; i++) {
      const line = stripVTControlCharacters(state.pending.replace(/\r$/, ""));
      const startsKey = /-----BEGIN [^-]*PRIVATE KEY-----/.test(line);
      const insideKey = state.privateKey || startsKey;
      state.privateKey = insideKey && !/-----END [^-]*PRIVATE KEY-----/.test(line);
      const safe = startsKey
        ? "[redacted private key]"
        : insideKey
          ? null
          : state.overflow || line.length > maxLineChars
            ? "[long line omitted]"
            : redactToolOutput(line, secretLines);
      if (safe !== null) {
        tail += (stream === "stderr" ? "[stderr] " : "") + safe + "\n";
        if (tail.length > maxChars - marker.length) {
          truncated = true;
          tail = tail.slice(-(maxChars - marker.length));
        }
      }
      state.pending = lines[i];
      state.overflow = false;
    }
    if (state.pending.length > maxLineChars) {
      state.overflow = true;
      // Keep enough of the line to detect private-key markers on either end.
      state.pending = truncateOutput(state.pending, maxLineChars);
    }
  };
  return { append, read: () => (truncated ? marker : "") + tail };
}
