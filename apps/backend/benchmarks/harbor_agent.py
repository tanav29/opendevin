"""Run OpenDevin on the host and execute its workspace tools in Harbor."""

import asyncio
import json
import math
import os
import shlex
import tempfile
from pathlib import Path, PurePosixPath

from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


class OpenDevinAgent(BaseAgent):
    @staticmethod
    def name() -> str:
        return "opendevin"

    def version(self) -> str | None:
        return None

    async def setup(self, environment: BaseEnvironment) -> None:
        pass

    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        pwd = await environment.exec("pwd", timeout_sec=10)
        if pwd.return_code != 0 or not (pwd.stdout or "").strip().startswith("/"):
            raise RuntimeError("Could not resolve the task's workspace directory.")
        workspace = PurePosixPath(pwd.stdout.strip())
        backend = Path(__file__).resolve().parents[1]
        runner = os.environ.get("OPENDEVIN_BENCH_RUNNER", "benchmarks/runner.ts")
        env = dict(os.environ)
        if self.model_name:
            env["MODEL"] = self.model_name

        with (self.logs_dir / "runner.stderr.log").open("wb") as stderr:
            process = await asyncio.create_subprocess_exec(
                "node", "--env-file-if-exists=.env", "--import", "tsx", runner,
                cwd=backend, env=env, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=stderr, limit=2_000_000,
            )
            try:
                async def send(value: dict) -> None:
                    process.stdin.write((json.dumps(value) + "\n").encode("utf-8"))
                    await process.stdin.drain()

                await send({"instruction": instruction, "workspacePath": str(workspace)})
                while line := await process.stdout.readline():
                    event = json.loads(line)
                    if "op" not in event:
                        break
                    try:
                        response = {"value": await self._execute(environment, workspace, event)}
                    except Exception as error:
                        response = {"error": str(error)}
                    await send(response)
                else:
                    raise RuntimeError("OpenDevin runner exited without reporting a result.")
                if "error" in event:
                    raise RuntimeError(event["error"])
                if await process.wait() != 0:
                    raise RuntimeError("OpenDevin runner exited unsuccessfully.")

                (self.logs_dir / "runner-result.json").write_text(
                    json.dumps(event, indent=2), encoding="utf-8"
                )
                usage = event.get("usage", {})
                context.n_input_tokens = usage.get("inputTokens")
                context.n_output_tokens = usage.get("outputTokens")
            finally:
                if process.returncode is None:
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass
                    await process.wait()

    async def _execute(self, environment: BaseEnvironment, workspace: PurePosixPath, event: dict):
        operation = event["op"]
        if operation == "run":
            result = await environment.exec(
                event["command"], cwd=str(workspace),
                timeout_sec=math.ceil(event.get("timeoutMs", 30_000) / 1000),
            )
            return {
                "exitCode": result.return_code,
                "stdout": result.stdout or "",
                "stderr": result.stderr or "",
            }

        relative = PurePosixPath(event["path"])
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError("Invalid workspace path.")
        path = str(workspace / relative)
        if operation == "read":
            result = await environment.exec(f"cat -- {shlex.quote(path)}", timeout_sec=30)
            if result.return_code != 0:
                raise RuntimeError(result.stderr or f"Could not read {relative}.")
            return result.stdout or ""
        if operation == "write":
            with tempfile.TemporaryDirectory() as directory:
                source = Path(directory) / "content"
                source.write_bytes(event["content"].encode("utf-8"))
                await environment.upload_file(source, path)
            return None
        raise ValueError(f"Unknown workspace operation: {operation}")
