# OpenDevin

OpenDevin is a human-in-the-loop coding workspace. Sign in with GitHub, open a repository in an isolated E2B sandbox, chat with an AI coding agent, inspect the terminal and file changes, preview the running application, and push the result to a GitHub branch.

The project is intended for local development and experimentation. Agent actions are visible and reviewable; this is not an unattended production deployment system.

## What it does

- GitHub OAuth through Better Auth
- Public and private GitHub repositories, and public repositories from other Git hosts
- Projects, sessions, branch selection, and persisted chat history
- Streaming AI agent responses through a shared provider, connected ChatGPT plans, or OpenAI-compatible APIs
- E2B sandboxes with tools for reading, writing, searching, and running commands
- An interactive terminal running in the session sandbox
- File tree, diff review, file editing, and per-file revert
- Configurable setup scripts, development commands, ports, and environment variables
- Preview URLs for services running inside a sandbox
- Commit and push changes to a GitHub branch

## Repository layout

This is a pnpm workspace managed with Turborepo:

```text
apps/frontend   Next.js 16 + React 19 application     http://localhost:3000
apps/backend    Express 5 API                         http://localhost:3001
                Better Auth + Prisma + PostgreSQL
                OpenRouter AI SDK + E2B sandboxes
docs/           Design and implementation notes
```

The frontend calls the backend over HTTP. The backend owns authentication, persistence, project and session APIs, sandbox lifecycle, agent execution, terminal access, diffs, previews, and GitHub publishing.

Important backend modules:

- `apps/backend/src/index.ts` — starts the API
- `apps/backend/src/application.ts` — Express app, CORS, Better Auth, routes, and errors
- `apps/backend/src/routes/` — project, session, chat, workspace, GitHub, and health routes
- `apps/backend/src/auth/auth.ts` — Better Auth configuration
- `apps/backend/src/chat.ts` and `apps/backend/src/agent.ts` — agent turns, streaming, tools, and persistence
- `apps/backend/src/sandbox.ts` — E2B creation, repository cloning, commands, and port probing
- `apps/backend/src/routes/terminal.ts` — authorizes direct terminal access to the session sandbox
- `apps/backend/prisma/schema.prisma` — PostgreSQL data model

Important frontend directories:

- `apps/frontend/app/` — Next.js routes and session views
- `apps/frontend/components/` — application components
- `apps/frontend/components/ui/` — local shadcn-style primitives; keep these reusable files unchanged when possible
- `apps/frontend/lib/api.ts` — authenticated API client

## Requirements

- Node.js 22 or newer
- pnpm 11 (the root `package.json` pins pnpm 11.21.0; `corepack enable` is recommended)
- A GitHub OAuth app
- A shared model endpoint or a personal provider connection for agent requests
- An E2B API key

## Environment configuration

Create the backend environment file from the checked-in example:

```bash
cp apps/backend/.env.example apps/backend/.env
```

Set these values in `apps/backend/.env`:

```dotenv
DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require"
REDIS_URL="redis://127.0.0.1:6379"
BETTER_AUTH_SECRET="replace-with-a-long-random-secret"
BETTER_AUTH_URL="http://localhost:3001"
PORT="3001"
FRONTEND_ORIGINS="http://localhost:3000"

GITHUB_CLIENT_ID="your-github-client-id"
GITHUB_CLIENT_SECRET="your-github-client-secret"

MODEL="openai/gpt-4o-mini"
OPENROUTER_API_KEY="your-openrouter-api-key"
E2B_API_KEY="your-e2b-api-key"
```

### Providers

**Settings → Providers** is where users connect accounts, add personal providers, and set the default for new sessions. The task form also allows a provider override for each new session. A session stores its provider and model for later turns.

The **Free** option uses the deployment's shared credentials. To configure a shared OpenAI-compatible endpoint, set `FREE_PROVIDER_BASE_URL`, `FREE_PROVIDER_MODEL`, and `FREE_PROVIDER_API_KEY` if required. For an OpenRouter deployment, `OPENROUTER_API_KEY` and `MODEL` also configure Free when `FREE_PROVIDER_BASE_URL` is empty. Use a free model ID or an endpoint whose usage the deployment covers.

Users adding their own OpenAI-compatible provider enter a public HTTPS base URL, a Chat Completions model ID, and an API key if required. For OpenAI API key billing, use `https://api.openai.com/v1`.

For hosted **Continue with ChatGPT**, set `CHATGPT_CLIENT_ID` to an OAuth client approved for ChatGPT plan usage. Set `CHATGPT_CLIENT_SECRET` for a confidential client using `client_secret_basic`. Register `/api/settings/providers/chatgpt/callback` on the `BETTER_AUTH_URL` origin as the exact callback URL. [OpenAI client registration](https://developers.openai.com/siwc/request-client-id)

For local open-source sign-in, set `CHATGPT_LOCAL_HOST_ID` to a stable `urn:uuid:<UUID>` value and leave `CHATGPT_CLIENT_ID` empty. Use `http://127.0.0.1` for both `BETTER_AUTH_URL` and the frontend origin, with their respective ports. Set `NEXT_PUBLIC_API_URL` to the same backend address and open the frontend at `127.0.0.1`. A user needs an eligible ChatGPT plan for inference. [OpenAI local sign-in guide](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)

The frontend API URL can be configured with `NEXT_PUBLIC_API_URL` as shown in `apps/frontend/.env.example`. Set `FRONTEND_ORIGINS` to the frontend origin for authentication and CORS. Set `EXA_API_KEY` to enable agent web search.

Set `REDIS_URL` to the same Redis instance on each backend to recover in-progress replies after a reload. Completed replies are saved to PostgreSQL. A connected chat can still stream if Redis is unconfigured or unavailable.

Do not commit either environment file.

## Test chat with Emulate

Set `NODE_ENV=test` in `apps/backend/.env`, then run this command and restart the backend.

```bash
pnpm --filter @opendevin/backend emulate
```

Chat inference uses Emulate without an OpenRouter key. Sign in and start a blank workspace to test the real session UI and sandbox tools. A regular prompt streams a randomized Markdown summary, plan updates, live command output, successful and failed tools, a downloadable report, and follow-up suggestions. The file tools write sample files under `.opendevin-emulate/` in the workspace. Web search uses `EXA_API_KEY` if configured.

Send `emulate:question` to test submitting a questionnaire, `emulate:error` to test a model error, or `emulate:stop` to get a delayed reply you can stop.

## GitHub OAuth setup

Create a GitHub OAuth App and set its authorization callback URL to:

```text
http://localhost:3001/api/auth/callback/github
```

OpenDevin requests `read:user`, `user:email`, and `repo` access. The repository scope is used to clone private repositories and push commits. If an existing GitHub token does not have the required access, sign out and sign in again after changing the OAuth app permissions.

## Installation and first run

From the repository root:

```bash
corepack enable
pnpm install
pnpm --filter @opendevin/backend exec prisma migrate deploy
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). Check the backend at [http://localhost:3001/api/health](http://localhost:3001/api/health); it should return `{ "ok": true }`.

The database command applies migrations to the PostgreSQL database specified by `DATABASE_URL`. Deploy the provider migration with the matching backend version. Prisma Client is generated automatically by the backend build, or explicitly with this command.

```bash
pnpm --filter @opendevin/backend db:generate
```

## Common commands

```bash
pnpm dev                                      # Run frontend and backend
pnpm build                                    # Build every workspace
pnpm lint                                     # Lint every workspace
pnpm format                                   # Check formatting
pnpm format:fix                               # Format every workspace

pnpm --filter @opendevin/frontend dev        # Run only the frontend
pnpm --filter @opendevin/backend dev         # Run only the backend
pnpm --filter @opendevin/backend build       # Generate Prisma Client and compile API
pnpm --filter @opendevin/backend start       # Run the compiled backend
pnpm --filter @opendevin/backend exec prisma migrate deploy # Apply database migrations
pnpm --filter @opendevin/backend db:migrate  # Create/apply a development migration
pnpm --filter @opendevin/backend db:reset    # Reset the development database
pnpm --filter @opendevin/backend exec prisma studio
```

## Typical workflow

1. Sign in with GitHub.
2. Create a project from a repository URL, or use a blank project.
3. Configure an optional setup script, development command, port, and environment variables.
4. Start a session, choose a branch, and send the first prompt.
5. OpenDevin creates an E2B sandbox, clones the repository, runs the setup script, and starts the agent turn.
6. Review the agent response, files, terminal output, plan, and changes.
7. Start the development server from the Preview panel or terminal, then open the E2B preview URL.
8. Revert individual files or commit and push changes to GitHub.

If a project has a `dev` script, the Preview panel can infer a command from `package.json`. Otherwise configure a command explicitly. The service must listen on `0.0.0.0` inside the sandbox; OpenDevin sets this for its inferred commands.

## API and connection notes

All application routes are under `/api` and require the Better Auth session unless noted:

| Area | Routes |
| --- | --- |
| Health | `GET /api/health` |
| Auth | Better Auth routes under `/api/auth/*` |
| User and GitHub | `GET /api/me`, `GET /api/github/repos` |
| Projects | `/api/projects` and `/api/projects/:id` |
| Sessions | `/api/sessions`, `/api/sessions/:id`, and related session actions |
| Chat | `POST /api/sessions/:id/chat`, `POST /api/sessions/:id/stop` |
| Workspace | Diff, files, revert, preview, dev server, commit, and draft pull-request routes under `/api/sessions/:id/*` |
| Terminal | `POST /api/sessions/:id/terminal` for sandbox-scoped credentials |

The chat endpoint streams responses. Session status is available as server-sent events at `GET /api/sessions/:id/events`, with `GET /api/sessions/:id/status` as a polling fallback. Session lists and transcripts return `items` and `nextCursor`. Pass the cursor as the `before` query parameter to load the next page.

The terminal connects directly to E2B's native PTY. Reloading the same tab can reattach to its running shell. Each tab opens its own shell, and the stream only includes live output. The credential grants access to the sandbox's processes and files, so treat it like shell access.

## Data, sandboxes, and security

- PostgreSQL stores users, Better Auth accounts and sessions, projects, project sessions, and chat messages.
- Each API operation checks that the authenticated user owns the project or session being accessed.
- GitHub access tokens are kept server-side and used for private clones and GitHub pushes. Never log, commit, or expose them to the frontend.
- E2B sandboxes are temporary cloud workspaces with a one-hour timeout. Reconnect reattaches to a live sandbox or, after confirmation, starts from a fresh checkout.
- Project environment variables are passed into setup and development commands inside the sandbox. Do not put secrets in repository files or prompts.
- Never commit `.env` files, API keys, OAuth secrets, or tokens.

### Session diffs

The **Git** tab shows the net changes since the sandbox's starting commit, including committed edits and nonignored new files. The last successful diff is stored in PostgreSQL and remains available for review and download after the sandbox expires. A fresh sandbox starts from a clean checkout. The previous diff remains available until the replacement sandbox has changes to save.

Apply the database migrations with `pnpm --filter @opendevin/backend exec prisma migrate deploy` before deploying.

## Development notes

- The current backend is Express, not Hono.
- The current persistence layer is Prisma with PostgreSQL, not Drizzle or Convex.
- Frontend application code belongs in `apps/frontend`; avoid editing reusable files in `apps/frontend/components/ui/`.
- Keep changes focused and run the relevant build, lint, or formatting command before opening a pull request.

## License

No license has been specified yet.
