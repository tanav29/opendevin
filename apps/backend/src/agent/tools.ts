import { tool } from "ai";
import { Sandbox } from "e2b";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { LIMITS, WORKSPACE_PATH } from "../config.ts";
import { sanitizeRel, shellQuote } from "../lib/sanitize.ts";
import { runSandbox } from "../lib/lib.ts";
import { webSearch } from "@exalabs/ai-sdk";

import { questionnaireSchema } from "../lib/questionnaire.ts";

export const planSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(500).optional(),
  steps: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        status: z.enum(["pending", "running", "done"]),
      }),
    )
    .min(1)
    .max(12),
});
export type AgentPlan = z.infer<typeof planSchema>;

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
      const agentsmd = await sandbox.files.read(`${WORKSPACE_PATH}/AGENTS.md`);
      const claudemd = await sandbox.files.read(`${WORKSPACE_PATH}/CLAUDE.md`);

      projectInstructions = agentsmd + claudemd;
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

// Redact common credential forms and known project secrets before output is stored or sent.
export function redactToolOutput(text: string, secrets: string[] = []): string {
  let safe = text;
  for (const secret of secrets
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)) {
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

export function sandboxTools(sandbox: Sandbox, secrets: string[] = []) {
  const cwd = WORKSPACE_PATH;
  const workspace = {
    run: (command: string, timeoutMs?: number) =>
      runSandbox(sandbox, command, cwd, timeoutMs),
    read: (path: string) => sandbox.files.read(`${cwd}/${path}`),
    write: (path: string, content: string) =>
      sandbox.files.write(`${cwd}/${path}`, content),
  };

  return {
    ask_user: tool({
      description:
        "Ask one questionnaire of blocking clarifications. Items can have single or multiple choices, a freeform input, or both. Use stable choice values and unique question names. The result contains answers keyed by name, each an array of choice values or typed text. An empty array means skipped. Make reasonable assumptions for routine choices.",
      inputSchema: questionnaireSchema,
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
        "Publish the full plan before starting multi-step work. Resend the same title and all steps when their status changes. Skip for simple tasks.",
      inputSchema: planSchema,
      execute: async (plan) => plan,
    }),

    listFiles: tool({
      description: "List entries in a workspace directory.",
      inputSchema: z.object({
        path: z.string().default(".").describe("Workspace-relative directory"),
      }),
      execute: async ({ path }) => {
        const rel = sanitizeRel(path);
        if (rel === null) return "Invalid path.";
        const target = shellQuote(rel || ".");
        const { exitCode, stdout, stderr } = await workspace.run(
          `ls -- ${target}`,
        );
        const output = redactToolOutput(
          stripVTControlCharacters(exitCode === 0 ? stdout : stderr),
          secrets,
        );
        return exitCode === 0
          ? truncateOutput(output, LIMITS.toolStdoutChars)
          : `exit=${exitCode}\n${truncateOutput(output, LIMITS.toolStderrChars)}`;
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
      execute: async ({ command, timeoutMs, max_output_chars }) => {
        const result = await workspace.run(command, timeoutMs);
        const stdout = redactToolOutput(
          stripVTControlCharacters(result.stdout),
          secrets,
        );
        const stderr = redactToolOutput(
          stripVTControlCharacters(result.stderr),
          secrets,
        );
        return (
          `exit=${result.exitCode}` +
          (stdout
            ? `\nstdout:\n${truncateOutput(stdout, max_output_chars)}`
            : "") +
          (stderr
            ? `\nstderr:\n${truncateOutput(stderr, LIMITS.toolStderrChars)}`
            : "")
        );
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
