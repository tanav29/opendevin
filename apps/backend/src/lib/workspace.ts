import { Sandbox } from "e2b";
import { prisma } from "../db/prisma.ts";
import { DIFF_MAX_BYTES, MAX_UNTRACKED_FILES, WORKSPACE_PATH } from "../config.ts";
import { runSandbox } from "./lib.ts";
import { shellQuote } from "./sanitize.ts";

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
  selectedPaths?: string[],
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
  const pathArgs = selectedPaths?.length ? " " + selectedPaths.map(shellQuote).join(" ") : "";
  const head = await run(
    `git diff ${diffOptions} ${shellQuote(baseCommit || "HEAD")} --${pathArgs}`,
  );
  if (head.exitCode === 0 || head.exitCode === 1) {
    tracked = head.stdout || "";
  } else if (baseCommit) {
    throw new Error("The session's starting commit is unavailable.");
  } else {
    const [staged, unstaged] = await Promise.all([
      run(`git diff --cached ${diffOptions} --${pathArgs}`),
      run(`git diff ${diffOptions} --${pathArgs}`),
    ]);
    if (staged.exitCode <= 1 && unstaged.exitCode <= 1) {
      tracked = [staged.stdout || "", unstaged.stdout || ""].filter(Boolean).join("\n");
    } else {
      throw new Error((head.stderr || head.stdout || "git diff failed").slice(0, 500));
    }
  }

  const listed = await run("git ls-files --others --exclude-standard -z");
  if (listed.exitCode !== 0) throw new Error("Could not list untracked workspace files.");
  const untrackedNames = listed.stdout
    .split("\0")
    .filter((name) => name && (!selectedPaths?.length || selectedPaths.includes(name)));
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

type SessionDiffSource = {
  id: string;
  sandboxId: string;
  diffBaseCommit: string | null;
  lastDiff: string | null;
  lastDiffAt: Date | null;
  lastDiffTruncated: boolean | null;
  lastDiffFromReplacedSandbox: boolean;
};

export async function captureWorkspaceDiff(session: SessionDiffSource) {
  const capturedAt = new Date();
  const sandbox = await Sandbox.connect(session.sandboxId);
  const diffBaseCommit =
    session.diffBaseCommit ?? (await readWorkspaceHead(sandbox, WORKSPACE_PATH));
  const patch = await readWorkspaceDiff(sandbox, WORKSPACE_PATH, diffBaseCommit);

  // Keep the previous patch visible until the replacement has changes of its own.
  if (session.lastDiffFromReplacedSandbox && session.lastDiff && !patch.diff) return null;
  if (
    !session.lastDiffFromReplacedSandbox &&
    session.lastDiffAt &&
    session.diffBaseCommit === diffBaseCommit &&
    session.lastDiff === patch.diff &&
    Boolean(session.lastDiffTruncated) === patch.truncated
  ) {
    return patch;
  }

  await prisma.projectSession.updateMany({
    where: {
      id: session.id,
      sandboxId: session.sandboxId,
      diffBaseCommit: session.diffBaseCommit,
      OR: [{ lastDiffAt: null }, { lastDiffAt: { lt: capturedAt } }],
    },
    data: {
      diffBaseCommit,
      lastDiff: patch.diff,
      lastDiffAt: capturedAt,
      lastDiffTruncated: patch.truncated,
      lastDiffFromReplacedSandbox: false,
    },
  });
  return patch;
}

export async function snapshotWorkspaceDiff(sessionId: string): Promise<void> {
  try {
    const session = await prisma.projectSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        sandboxId: true,
        diffBaseCommit: true,
        lastDiff: true,
        lastDiffAt: true,
        lastDiffTruncated: true,
        lastDiffFromReplacedSandbox: true,
      },
    });
    if (session?.sandboxId) await captureWorkspaceDiff(session);
  } catch {
    // Preserve the last successful diff if the sandbox or database is unavailable.
  }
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
