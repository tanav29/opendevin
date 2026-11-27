# Terminal-Bench 2.1

The Harbor adapter runs OpenDevin's model loop and workspace tools against the official task containers and verifiers. The app's web and interactive chat tools are omitted from these unattended trials. OpenRouter requests run on the host, and Harbor runs workspace commands in each trial's container.

Install the repository dependencies with `pnpm install` and start a Linux Docker engine. Supply `OPENROUTER_API_KEY` in the host environment or `apps/backend/.env`. Install `uv`, then clone the benchmark from the repository root and pin the revision used here.

```sh
git clone --config core.autocrlf=false https://github.com/harbor-framework/terminal-bench-2-1.git ../terminal-bench-2-1
git -C ../terminal-bench-2-1 checkout 12b7565679ce5006230b820666353673a133db93
```

Run the three-task comparison from the repository root. In PowerShell, replace the two `export` lines with `$env:PYTHONDONTWRITEBYTECODE = '1'` and `$env:PYTHONPATH = (Resolve-Path 'apps/backend/benchmarks').Path`, then run the `uvx` command on one line.

```sh
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="$PWD/apps/backend/benchmarks"
uvx --from harbor==0.27.0 harbor run -p ../terminal-bench-2-1/tasks \
  -i build-cython-ext -i kv-store-grpc -i largest-eigenval \
  -a harbor_agent:OpenDevinAgent -m nvidia/nemotron-3.5-super-vl:free \
  -n 2 -k 1 -o apps/backend/.output/terminal-bench --job-name comparison
```

Read `result.json` in the job directory for Harbor's aggregate result. Each trial's `result.json` contains the verifier reward and any exception. `agent/runner-result.json` records the finish reason, model steps, and token usage. Use the same benchmark revision, task selection, model, and attempt count to compare harness revisions. `OPENDEVIN_BENCH_RUNNER` can point to a different harness entry point with the same protocol, relative to `apps/backend`. This sample covers three tasks and yields a sample pass rate.

For an OpenAI-compatible endpoint, set `OPENDEVIN_BENCH_BASE_URL` to its API base URL and pass its model ID with `-m`. For Ollama, use `http://127.0.0.1:11434/v1`. The runner sends `OPENDEVIN_BENCH_API_KEY` to this endpoint if provided.

For the local comparison, use `-i kv-store-grpc -i largest-eigenval -n 1 -k 1` with an Ollama model created from `gemma4:e2b` using `num_ctx 16384`, `temperature 0.2`, and `seed 42` in its Modelfile.

On Windows with Kiri, Docker may copy verifier files into `verifier/verifier/` inside the trial directory. If Harbor reports a missing reward, check the verifier's `reward.txt` and test output in that subdirectory. A verifier reward from a trial that had an agent or environment error does not establish a harness score.
