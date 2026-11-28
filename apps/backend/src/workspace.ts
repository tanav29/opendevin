import { Sandbox } from "e2b";
import { prisma } from "./db/prisma.js";
import { DIFF_MAX_BYTES, MAX_UNTRACKED_FILES, WORKSPACE_PATH } from "./config.js";
import { runSandbox } from "./sandbox-command.js";
import { shellQuote } from "./sanitize.js";

export const GIT_WORKSPACE_STATUS = "git status --porcelain=v1 -z -uall";

export function parseWorkspaceStatus(stdout: string) {
  const entries = stdout.split("\0");
  const changes: { path: string; oldPath?: string; index: string; worktree: string }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const index = entry[0];
    const worktree = entry[1];
    const path = entry.slice(3);
    const oldPath = /[RC]/.test(index + worktree) ? entries[++i] : undefined;
    changes.push({ path, oldPath, index, worktree });
  }
  return changes;
}

export const FRESH_CLONE_WARNING =
  "Fresh sandbox created; the previous workspace was not restored. Review the saved patch before continuing.";

export function hasUnrestoredWorkspace(lastError: string | null | undefined): boolean {
  return typeof lastError === "string" && lastError.startsWith(FRESH_CLONE_WARNING);
}

export function withContinuityWarning(
  previous: string | null | undefined,
  message: string,
): string {
  return hasUnrestoredWorkspace(previous) ? `${FRESH_CLONE_WARNING}\n${message}` : message;
}

function truncateAtFileBoundary(diff: string): string {
  if (diff.length <= DIFF_MAX_BYTES) return diff;
  const cut = diff.lastIndexOf("\ndiff --git ", DIFF_MAX_BYTES);
  return cut <= 0 ? diff.slice(0, DIFF_MAX_BYTES) : diff.slice(0, cut);
}

export async function readWorkspaceHead(sandbox: Sandbox, cwd: string): Promise<string | null> {
  const head = await runSandbox(sandbox, "git rev-parse --verify HEAD", cwd);
  return head.exitCode === 0 ? head.stdout.trim() : null;
}

// Compare with a fixed commit for session review, or with HEAD for publishing.
// Git omits untracked files, so diff each one against /dev/null.
export async function readWorkspaceDiff(
  sandbox: Sandbox,
  cwd: string,
  baseCommit?: string | null,
): Promise<{ diff: string; truncated: boolean }> {
  const run = (command: string) => runSandbox(sandbox, command, cwd);

  try {
    const rev = await run("git rev-parse --git-dir");
    if (rev.exitCode !== 0) throw new Error("Workspace is not a Git repository.");
  } catch (error) {
    throw error instanceof Error ? error : new Error("Could not inspect the Git workspace.");
  }

  let tracked = "";
  const diffOptions = "--no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/";
  const head = await run(`git diff ${diffOptions} ${shellQuote(baseCommit || "HEAD")} --`);
  if (head.exitCode === 0 || head.exitCode === 1) {
    tracked = head.stdout || "";
  } else if (baseCommit) {
    throw new Error("The session's starting commit is unavailable.");
  } else {
    const [staged, unstaged] = await Promise.all([
      run(`git diff --cached ${diffOptions}`),
      run(`git diff ${diffOptions}`),
    ]);
    if (staged.exitCode <= 1 && unstaged.exitCode <= 1) {
      tracked = [staged.stdout || "", unstaged.stdout || ""].filter(Boolean).join("\n");
    } else {
      throw new Error((head.stderr || head.stdout || "git diff failed").slice(0, 500));
    }
  }

  const listed = await run("git ls-files --others --exclude-standard -z");
  if (listed.exitCode !== 0) throw new Error("Could not list untracked workspace files.");
  const untrackedNames = listed.stdout.split("\0").filter(Boolean);
  let truncated = untrackedNames.length > MAX_UNTRACKED_FILES;

  let diff = tracked;
  for (const name of untrackedNames.slice(0, MAX_UNTRACKED_FILES)) {
    if (diff.length > DIFF_MAX_BYTES) {
      truncated = true;
      break;
    }
    const out = await run(`git diff --no-index ${diffOptions} -- /dev/null ${shellQuote(name)}`);
    if (out.exitCode > 1) throw new Error("Could not diff an untracked workspace file.");
    diff += out.stdout;
  }

  return {
    diff: truncateAtFileBoundary(diff),
    truncated: truncated || diff.length > DIFF_MAX_BYTES,
  };
}

// Best-effort diff snapshot so the Changes tab survives sandbox expiry. The
// caller owns the final lifecycle status; failures must not silently become idle.
export async function snapshotWorkspaceDiff(sessionId: string): Promise<void> {
  const session = await prisma.projectSession.findUnique({ where: { id: sessionId } });
  if (!session?.sandboxId) return;
  // A confirmed replacement leaves the previous review-only patch authoritative
  // until the user explicitly acts on it. Never overwrite it with fresh-clone state.
  if (hasUnrestoredWorkspace(session.lastError)) return;
  try {
    const capturedAt = new Date();
    const sandbox = await Sandbox.connect(session.sandboxId);
    const cwd = session.workspacePath || WORKSPACE_PATH;
    const diffBaseCommit = session.diffBaseCommit ?? (await readWorkspaceHead(sandbox, cwd));
    const { diff, truncated } = await readWorkspaceDiff(sandbox, cwd, diffBaseCommit);
    await prisma.projectSession.updateMany({
      where: {
        id: sessionId,
        sandboxId: session.sandboxId,
        diffBaseCommit: session.diffBaseCommit,
        OR: [{ lastDiffAt: null }, { lastDiffAt: { lt: capturedAt } }],
      },
      data: {
        diffBaseCommit,
        lastDiff: diff,
        lastDiffAt: capturedAt,
        lastDiffTruncated: truncated,
      },
    });
  } catch {
    // Unreachable sandbox: keep the last known diff and let the caller set state.
  }
}

export async function snapshotDiffAndIdle(sessionId: string): Promise<void> {
  await snapshotWorkspaceDiff(sessionId);
  await prisma.projectSession.update({ where: { id: sessionId }, data: { status: "idle" } });
}

// Skills installed via skills.sh (`.agents/skills/`, `skills-lock.json`) are
// agent tooling, not project code. Keep them out of version control so
// commits and the Changes tab only ever carry real code changes. Idempotent.
export async function ensureSkillsIgnored(sandbox: Sandbox, cwd: string): Promise<void> {
  const file = `${cwd}/.gitignore`;
  const entries = [".agents/", "skills-lock.json"];
  let current = "";
  try {
    const contents = await sandbox.files.read(file);
    if (typeof contents === "string") current = contents;
  } catch {
    // No .gitignore yet — create one below.
  }
  const missing = entries.filter(
    (entry) =>
      !new RegExp(`(^|\\n)${entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\n|$)`).test(current),
  );
  if (missing.length === 0) return;
  const base = current && !current.endsWith("\n") ? `${current}\n` : current;
  await sandbox.files.write(
    file,
    `${base}\n# Agent skills installed from skills.sh (tooling, not project code)\n${missing.join("\n")}\n`,
  );
}

const TREE_SKIP_DIRS: Record<string, true> = { ".git": true, node_modules: true };

export async function listWorkspaceTree(
  sandbox: Sandbox,
  cwd: string,
  limit = 5000,
): Promise<{ paths: string[]; truncated: boolean }> {
  const paths: string[] = [];
  const queue: string[] = [""];
  const DIR_LIMIT = 10_000;
  let truncated = false;
  for (let head = 0; head < queue.length && head < DIR_LIMIT; head++) {
    const dir = queue[head];
    let entries;
    try {
      entries = await sandbox.files.list(dir ? `${cwd}/${dir}` : cwd);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (rel.split("/").some((part) => TREE_SKIP_DIRS[part])) continue;
      if (entry.type === "dir") {
        queue.push(rel);
      } else {
        paths.push(rel);
        if (paths.length >= limit) {
          truncated = true;
          break;
        }
      }
    }
    if (truncated) break;
  }
  if (queue.length > DIR_LIMIT) truncated = true;
  paths.sort();
  return { paths, truncated };
}
