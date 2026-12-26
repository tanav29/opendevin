# OpenDevin

OpenDevin is a human-in-the-loop coding workspace. Sign in with GitHub, open a repository in an isolated E2B sandbox, chat with an AI coding agent, inspect the terminal and file changes, preview the running application, and push the result to a GitHub branch.

The project is intended for local development and experimentation. Agent actions are visible and reviewable; this is not an unattended production deployment system.

## What it does

- GitHub OAuth through Better Auth
- Public and private GitHub repositories, and public repositories from other Git hosts
- Projects, sessions, branch selection, and persisted chat history
- Streaming AI agent responses through OpenRouter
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
```

The frontend calls the backend over HTTP. The backend owns authentication, persistence, project and session APIs, sandbox lifecycle, agent execution, terminal access, diffs, previews, and GitHub publishing.

Important backend modules:

- `apps/backend/src/index.ts` — Express entry point, CORS, and route registration
- `apps/backend/src/routes/` — project, session, chat, workspace, GitHub, and health routes
- `apps/backend/src/auth/auth.ts` — Better Auth configuration
- `apps/backend/src/agent/chat.ts` and `apps/backend/src/agent/agent.ts` — agent turns, streaming, tools, and persistence
- `apps/backend/src/agent/sandbox.ts` — E2B creation, repository cloning, commands, and port probing
- `apps/backend/src/routes/terminal.ts` — authorizes direct terminal access to the session sandbox
- `apps/backend/prisma/schema.prisma` — PostgreSQL data model

Important frontend directories:

- `apps/frontend/app/` — Next.js routes and session views
- `apps/frontend/components/` — application components
- `apps/frontend/components/ui/` — local shadcn-style primitives; keep these reusable files unchanged when possible
- `apps/frontend/lib/api.ts` — authenticated API client

## Requirements

- Node.js 22.19 or newer
- pnpm 11 (the root `package.json` pins pnpm 11.21.0; `corepack enable` is recommended)
- A GitHub OAuth app
- An OpenRouter API key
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

`MODEL` may be a full OpenRouter model ID such as `anthropic/claude-sonnet-4`; a model without a provider prefix is automatically treated as an OpenAI model. The backend currently reads `OPENROUTER_API_KEY` and does not use a separate `OPENAI_API_KEY`.

The frontend uses `http://localhost:3001` by default. Set `NEXT_PUBLIC_API_URL` in `apps/frontend/.env` or in the build environment when deploying to a different API URL. Next.js embeds the URL at build time. Set `FRONTEND_ORIGINS` to the allowed frontend origins for authentication and CORS. Separate multiple origins with commas and list the primary origin first. Optionally set `EXA_API_KEY` to enable agent web search.

Set `REDIS_URL` to the same Redis instance on each backend to recover in-progress replies after a reload. Completed replies are saved to PostgreSQL. A connected chat can still stream if Redis is unconfigured or unavailable.

Do not commit either environment file.

## Pro billing

1. Create a recurring Pro product in Dodo Payments. Set `DODO_PAYMENTS_PRO_PRODUCT_ID`, `DODO_PAYMENTS_API_KEY`, and `DODO_PAYMENTS_ENVIRONMENT` in the backend. Use `test_mode` for testing or `live_mode` for production, with credentials and product from that same mode.
2. In Dodo Payments, add a webhook pointing to `/api/billing/dodo/webhook` on your public backend URL. Subscribe to all subscription events and set `DODO_PAYMENTS_WEBHOOK_KEY` to the webhook signing key. The API key needs access to checkout, customers, the customer portal, and subscription reads. [Dodo Payments webhook setup](https://docs.dodopayments.com/developer-resources/webhooks)
3. Apply the Prisma migrations and restart the backend. Checkout and the customer portal return to Settings on the first `FRONTEND_ORIGINS` entry.
4. Set `PRO_MODEL_ID`, `PRO_MODEL_BASE_URL`, and `PRO_MODEL_API_KEY` when the managed OpenAI-compatible provider is ready. Pro users can select it as their default for new sessions in Settings.

Free accounts can run 5 concurrent sandboxes and Pro accounts can run 20. Settings shows occupied slots and lets users stop a sandbox while keeping the session history. When Pro ends, new allocations use the Free limit and managed-model sessions use the server default. Running sandboxes remain available until stopped or expired.

## Test chat with Emulate

Set `NODE_ENV=test` in `apps/backend/.env`, then run this command from the repository root and restart the backend.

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

The database command applies migrations to the PostgreSQL database specified by `DATABASE_URL`. Deploy migrations with the matching backend version. Prisma Client is generated automatically by the backend build, or explicitly with:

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
pnpm --filter @opendevin/backend test        # Run backend tests
pnpm --filter @opendevin/backend start       # Run the compiled backend
pnpm --filter @opendevin/backend exec prisma migrate deploy # Apply database migrations
pnpm --filter @opendevin/backend db:migrate  # Create/apply a development migration
pnpm --filter @opendevin/backend db:reset    # Reset the development database
pnpm --filter @opendevin/backend exec prisma studio
```

Set `TEST_REDIS_URL` to run the Redis integration tests against a development Redis instance.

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
