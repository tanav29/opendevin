import { CommandExitError, type Sandbox } from "e2b";

export type SandboxResult = { exitCode: number; stdout: string; stderr: string };

// E2B throws for nonzero exits, which tools need to see together with the output.
export async function runSandbox(
  sandbox: Sandbox,
  command: string,
  cwd: string,
  timeoutMs = 30_000,
  envs?: Record<string, string>,
): Promise<SandboxResult> {
  try {
    const result = await sandbox.commands.run(command, { cwd, timeoutMs, envs });
    return { exitCode: result.exitCode, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    if (error instanceof CommandExitError) {
      return { exitCode: error.exitCode, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
    }
    throw error;
  }
}
