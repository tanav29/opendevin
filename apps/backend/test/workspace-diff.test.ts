import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Sandbox } from "e2b";

const exec = promisify(execFile);

test("session diff keeps committed and pending edits in one saved patch without checkpoints", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "opendevin-session-diff-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", args, { cwd });
  await git("init", "-q");
  await git("config", "user.name", "Session diff test");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "core.autocrlf", "false");
  const tracked = join(cwd, "tracked.txt");
  await writeFile(tracked, "original\n");
  await git("add", "tracked.txt");
  await git("commit", "-qm", "Initial commit");
  const session = {
    id: "session",
    sandboxId: "sandbox",
    workspacePath: cwd,
    diffBaseCommit: (await git("rev-parse", "HEAD")).stdout.trim(),
    lastDiff: "",
    lastDiffTruncated: false,
  };
  let checkpointWrites = 0;
  const globals = globalThis as { prisma?: unknown };
  const original = globals.prisma;
  globals.prisma = {
    projectSession: {
      findUnique: async () => ({ ...session }),
      updateMany: async ({ data }: { data: Partial<typeof session> }) =>
        Object.assign(session, data),
    },
    workspaceCheckpoint: { create: async () => checkpointWrites++ },
  };
  t.after(() => {
    globals.prisma = original;
  });
  t.mock.method(Sandbox, "connect", async () => ({
    commands: {
      run: async (command: string) => {
        // Git runs shell aliases through its bundled shell on Windows too.
        try {
          const out = await git("-c", `alias.sandbox=!${command}`, "sandbox");
          return { ...out, exitCode: 0 };
        } catch (error) {
          const out = error as { code: number; stdout: string; stderr: string };
          return { exitCode: out.code, stdout: out.stdout, stderr: out.stderr };
        }
      },
    },
  }));
  const { snapshotWorkspaceDiff } = await import("../src/workspace.js");

  await writeFile(tracked, "first turn\n");
  await snapshotWorkspaceDiff(session.id);
  assert.match(session.lastDiff, /\+first turn/);

  await git("commit", "-qam", "Agent commit");
  const untracked = join(cwd, "new file.txt");
  await writeFile(untracked, "second turn\n");
  await snapshotWorkspaceDiff(session.id);
  assert.match(session.lastDiff, /\+first turn/);
  assert.match(session.lastDiff, /\+second turn/);
  assert.equal(session.lastDiffTruncated, false);
  assert.equal(checkpointWrites, 0);

  await rm(untracked);
  await writeFile(tracked, "original\n");
  await snapshotWorkspaceDiff(session.id);
  assert.equal(session.lastDiff, "");
});
