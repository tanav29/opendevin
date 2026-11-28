import { tool } from "ai";
import { Sandbox } from "e2b";
import { setTimeout } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { LIMITS, WORKSPACE_PATH } from "../config.ts";
import { sanitizeRel, shellQuote } from "../lib/sanitize.ts";
import { runSandbox, type CommandOutput } from "../lib/lib.ts";
import { redactToolOutput } from "./tool-output.ts";
import { webSearch } from "@exalabs/ai-sdk";

export type SandboxToolset = ReturnType<typeof sandboxTools>;

// Tool results prefixed with this sentinel become a download card in the chat
// stream instead of a plain tool marker.
export const SHARED_FILE_PREFIX = "__FILE__";
export const SHARED_FILE_URL_TTL_SECONDS = 3600; // an hour

export async function connectSandboxTools(
  sandboxId: string,
  secrets: string[] = [],
): Promise<{
  tools: SandboxToolset;
  projectInstructions: string;
  sandbox: Sandbox;
} | null> {
  if (!sandboxId) return null;
  try {
    const sandbox = await Sandbox.connect(sandboxId);
    let projectInstructions = "";
    try {
      const contents = await sandbox.files.read(`${WORKSPACE_PATH}/AGENTS.md`);
      projectInstructions =
        typeof contents === "string" ? contents.slice(0, 20_000) : "";
    } catch {
      // Repositories without a root AGENTS.md use the default agent instructions.
    }
    return {
      tools: sandboxTools(sandbox, secrets),
      projectInstructions,
      sandbox,
    };
  } catch {
    return null;
  }
}

export function truncateOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = "\n... [output truncated] ...\n";
  if (maxChars <= marker.length) return marker.slice(0, maxChars);
  const kept = maxChars - marker.length;
  const head = Math.floor(kept / 2);
  return text.slice(0, head) + marker + text.slice(text.length - (kept - head));
}

function commandOutputTail(maxChars: number, secrets: string[]) {
  const maxLineChars = 12_000;
  const lineEdgeChars = maxLineChars / 2 - 1;
  const secretLines = secrets.flatMap((secret) => secret.split(/\r?\n/));
  const lineState = () => ({ pending: "", overflow: false, privateKey: false });
  const streams = { stdout: lineState(), stderr: lineState() };
  const marker = "[earlier output truncated]\n";
  const tailLimit = maxChars - marker.length;
  let tail = "";
  let truncated = false;

  const append: CommandOutput = (stream, chunk) => {
    const state = streams[stream];
    // Keep partial lines until the next chunk so split credentials can be redacted.
    const lines = (state.pending + chunk).split("\n");
    state.pending = lines.pop() ?? "";
    for (const raw of lines) {
      const line = stripVTControlCharacters(raw.replace(/\r$/, ""));
      const overflow = state.overflow || line.length > maxLineChars;
      state.overflow = false;

      const startsKey = /-----BEGIN [^-]*PRIVATE KEY-----/.test(line);
      const insideKey = state.privateKey || startsKey;
      state.privateKey =
        insideKey && !/-----END [^-]*PRIVATE KEY-----/.test(line);
      if (insideKey && !startsKey) continue;

      let safe = "[redacted private key]";
      if (!startsKey) {
        safe = overflow
          ? "[long line omitted]"
          : redactToolOutput(line, secretLines);
      }
      tail += (stream === "stderr" ? "[stderr] " : "") + safe + "\n";
      if (tail.length > tailLimit) {
        truncated = true;
        tail = tail.slice(-tailLimit);
      }
    }
    if (state.pending.length > maxLineChars) {
      state.overflow = true;
      state.pending =
        state.pending.slice(0, lineEdgeChars) +
        "…" +
        state.pending.slice(-lineEdgeChars);
    }
  };

  return { append, read: () => (truncated ? marker : "") + tail };
}

export function sandboxTools(sandbox: Sandbox, secrets: string[] = []) {
  const cwd = WORKSPACE_PATH;
  const workspace = {
    run: (command: string, timeoutMs?: number, onOutput?: CommandOutput) =>
      runSandbox(sandbox, command, cwd, timeoutMs, undefined, onOutput),
    read: (path: string) => sandbox.files.read(`${cwd}/${path}`),
    write: (path: string, content: string) =>
      sandbox.files.write(`${cwd}/${path}`, content),
  };

  // Preserve search errors through the output-limiting pipe.
  async function discover(command: string, limit: number) {
    const result = await workspace.run(
      `bash -o pipefail -c ${shellQuote(`${command} | head -n ${limit + 1}`)}`,
    );
    if (![0, 1, 141].includes(result.exitCode) || result.stderr.trim()) {
      return `Search failed (exit=${result.exitCode}): ${truncateOutput(result.stderr || result.stdout, 2000)}`;
    }
    const lines = result.stdout.trimEnd().split("\n").filter(Boolean);
    if (!lines.length) return "No matches.";
    return (
      truncateOutput(lines.slice(0, limit).join("\n"), LIMITS.toolStdoutChars) +
      (lines.length > limit
        ? "\nMore results; narrow the path/pattern or increase limit."
        : "")
    );
  }
  return {
    // have to improve it as so that it use more comprehensive way like what shadcn https://ui.shadcn.com/docs/components/base/questionnaire
    questionaire: tool({
      description:
        "Ask a blocking clarification in a questionnaire with 2-6 options and a custom answer field. Wait for submission; the answer will be returned as this tool's result. Make reasonable assumptions for routine choices.",
      inputSchema: z.object({
        question: z.string().describe("The clarifying question"),
        options: z
          .array(z.string())
          .min(2)
          .max(6)
          .describe("2-6 short answer options"),
      }),
      execute: async () =>
        "Questionnaire shown. Waiting for the user to submit an answer.",
    }),
    shareFile: tool({
      description:
        "Share a workspace file as a download card. Use when the user requests a file. The card appears automatically; do not repeat its link or name in your reply.",
      inputSchema: z.object({
        path: z.string().describe("Relative file path, e.g. 'report.pdf'"),
      }),
      execute: async ({ path }) => {
        const rel = sanitizeRel(path);
        if (rel === null || rel === "")
          return "Invalid path: must be a workspace-relative file, without '..'.";
        try {
          const full = `${cwd}/${rel}`;
          const info = await sandbox.files.getInfo(full);
          if (info.type === "dir")
            return "Cannot share a directory; share a file instead.";
          const url = await sandbox.downloadUrl(full, {
            useSignatureExpiration: SHARED_FILE_URL_TTL_SECONDS,
          });
          return `${SHARED_FILE_PREFIX}${JSON.stringify({
            name: rel.split("/").pop() || rel,
            path: rel,
            url,
            size: info.size,
          })}`;
        } catch {
          return `Could not share ${rel}: the file was not found in the workspace.`;
        }
      },
    }),
    updatePlan: tool({
      description:
        "Publish progress for multi-step work. Skip for simple tasks. Statuses: pending|in_progress|done.",
      inputSchema: z.object({
        tasks: z
          .array(
            z.object({
              title: z
                .string()
                .trim()
                .min(1)
                .max(200)
                .describe("Short step title"),
              status: z
                .enum(["pending", "in_progress", "done"])
                .describe("Step status"),
            }),
          )
          .min(1)
          .max(12),
      }),
      execute: async ({ tasks }) => `__PLAN__${JSON.stringify(tasks)}`,
    }),

    listFiles: tool({
      description:
        "Find workspace files by filename glob (e.g. '*.ts'). Excludes .git/node_modules. Narrow path/pattern before reading.",
      inputSchema: z.object({
        path: z.string().default("."),
        pattern: z.string().min(1).max(200).default("*"),
        limit: z.number().int().min(1).max(200).default(100),
      }),
      execute: async ({ path, pattern, limit }) => {
        const rel = sanitizeRel(path);
        if (rel === null) return "Invalid path.";
        const target = shellQuote(rel ? `./${rel}` : ".");
        const glob = shellQuote(pattern);
        const rgGlob = pattern === "*" ? "" : ` --glob ${glob}`;
        return discover(
          `if command -v rg >/dev/null 2>&1; then rg --files --hidden${rgGlob} --glob '!.git' --glob '!node_modules' -- ${target}; else find ${target} -type d \\( -name .git -o -name node_modules \\) -prune -o -type f -name ${glob} -print; fi`,
          limit,
        );
      },
    }),
    runCommand: tool({
      description: "Run a shell command",
      inputSchema: z.object({
        command: z
          .string()
          .describe("Shell command, e.g. 'ls -la && cat package.json'"),
        timeoutMs: z.number().int().min(1000).max(300_000).default(60_000),
        max_output_chars: z
          .number()
          .int()
          .min(500)
          .max(LIMITS.toolStdoutChars)
          .default(6000),
      }),
      execute: async function* ({ command, timeoutMs, max_output_chars }) {
        const log = commandOutputTail(max_output_chars, secrets);
        let update = Promise.withResolvers<void>();
        // Settle the promise even if the generator is paused while yielding a preview.
        const finished = workspace
          .run(command, timeoutMs, (stream, chunk) => {
            log.append(stream, chunk);
            update.resolve();
          })
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        let last = "";
        while (true) {
          const outcome = await Promise.race([finished, update.promise]);
          if (outcome) {
            if ("error" in outcome) throw outcome.error;
            const { exitCode } = outcome.result;
            const stdout = redactToolOutput(
              stripVTControlCharacters(outcome.result.stdout),
              secrets,
            );
            const stderr = redactToolOutput(
              stripVTControlCharacters(outcome.result.stderr),
              secrets,
            );
            yield `exit=${exitCode}` +
              (stdout
                ? `\nstdout:\n${truncateOutput(stdout, max_output_chars)}`
                : "") +
              (stderr
                ? `\nstderr:\n${truncateOutput(stderr, LIMITS.toolStderrChars)}`
                : "");
            return;
          }
          update = Promise.withResolvers<void>();
          const output = log.read();
          if (output === last) continue;
          last = output;
          yield { live: output };
          await Promise.race([finished, setTimeout(100)]);
        }
      },
    }),
    readFile: tool({
      description:
        "Read a workspace text file with line numbers. Use start_line/line_count for targeted reads; line numbers are not file content.",
      inputSchema: z.object({
        path: z.string().describe("Workspace-relative file path"),
        start_line: z.number().int().min(1).default(1),
        line_count: z.number().int().min(1).max(500).default(200),
      }),
      execute: async ({ path, start_line, line_count }) => {
        const rel = sanitizeRel(path);
        if (!rel) return "Invalid workspace-relative file path.";
        const lines = (await workspace.read(rel)).split(/\r?\n/);
        if (lines.at(-1) === "") lines.pop();
        if (!lines.length) return "Empty file.";
        if (start_line > lines.length) return `File has ${lines.length} lines.`;
        return lines
          .slice(start_line - 1, start_line - 1 + line_count)
          .map((line, index) => `${start_line + index}: ${line}`)
          .join("\n");
      },
    }),
    writeFile: tool({
      description:
        "Write or overwrite a text file in the workspace. Path is relative to workspace root.",
      inputSchema: z.object({
        path: z.string().describe("Relative file path"),
        content: z
          .string()
          .max(LIMITS.fileWriteChars)
          .describe("Full new file content"),
      }),
      execute: async ({ path, content }) => {
        const rel = sanitizeRel(path);
        if (rel === null || rel === "")
          return "Invalid path: must be a workspace-relative file, without '..'.";
        await workspace.write(rel, content);
        return `Wrote ${rel} (${content.length} chars)`;
      },
    }),
    editFile: tool({
      description:
        "Patch a text file with an exact string replacement. Prefer over write_file for small changes. old_string must appear exactly once.",
      inputSchema: z.object({
        path: z.string().describe("Relative file path"),
        old_string: z
          .string()
          .min(1)
          .max(50_000)
          .describe("Exact text to replace"),
        new_string: z
          .string()
          .max(LIMITS.fileWriteChars)
          .describe("Replacement text"),
      }),
      execute: async ({ path, old_string, new_string }) => {
        const rel = sanitizeRel(path);
        if (rel === null || rel === "")
          return "Invalid path: must be a workspace-relative file, without '..'.";
        const text = await workspace.read(rel);
        const first = text.indexOf(old_string);
        if (first === -1) return "old_string not found in file.";
        if (text.indexOf(old_string, first + 1) !== -1)
          return "old_string matches multiple locations: include more context to make it unique.";
        const next =
          text.slice(0, first) +
          new_string +
          text.slice(first + old_string.length);
        await workspace.write(rel, next);
        return `Patched ${rel} (${old_string.length} -> ${new_string.length} chars)`;
      },
    }),
    grep: tool({
      description: "Search workspace with ripgrep.",
      inputSchema: z.object({
        pattern: z.string().min(1).max(300).describe("Regex, e.g. 'useState'"),
        dir: z.string().default(".").describe("Relative dir to search"),
        glob: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Filename glob, e.g. '*.tsx'"),
        mode: z.enum(["content", "files"]).default("content"),
        limit: z.number().int().min(1).max(200).default(50),
      }),
      execute: async ({ pattern, dir, glob, mode, limit }) => {
        const rel = sanitizeRel(dir);
        if (rel === null) return "Invalid dir.";
        const target = shellQuote(rel ? `./${rel}` : ".");
        const flags = mode === "files" ? "-l" : "-Hn --no-heading";
        const filter = glob ? ` --glob ${shellQuote(glob)}` : "";
        const { exitCode, stdout, stderr } = await workspace.run(
          `rg ${flags}${filter} -e ${shellQuote(pattern)} -- ${target}`,
        );
        if (exitCode === 1) return "No matches.";
        if (exitCode !== 0)
          return truncateOutput(stderr, LIMITS.toolStderrChars);
        return truncateOutput(
          stdout.trimEnd().split("\n").slice(0, limit).join("\n"),
          LIMITS.toolStdoutChars,
        );
      },
    }),
    webSearch: webSearch(),
    // will add a webFetch tool
  };
}
