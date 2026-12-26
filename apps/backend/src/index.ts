import cors from "cors";
import express from "express";
import { createServer } from "node:http";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth/auth.ts";
import { env, frontendOrigins, LIMITS } from "./config.ts";
import { errorMiddleware } from "./lib/lib.ts";
import { prisma } from "./db/prisma.ts";
import billingRoutes, { dodoWebhook } from "./routes/billing.ts";
import chatRoutes from "./routes/chat.ts";
import githubRoutes from "./routes/github.ts";
import projectRoutes from "./routes/projects.ts";
import sessionRoutes from "./routes/sessions.ts";
import skillRoutes from "./routes/skills.ts";
import settingsRoutes from "./routes/settings.ts";
import terminalRoutes from "./routes/terminal.ts";
import workspaceRoutes from "./routes/workspace.ts";

const app = express().disable("x-powered-by");

app.use(cors({ origin: frontendOrigins, credentials: true }));
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(dodoWebhook);
app.use(express.json({ limit: LIMITS.routerJsonLimit }));
app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/", (_req, res) => res.json({ name: "OpenDevin API", ok: true }));

app.use(
  settingsRoutes,
  billingRoutes,
  githubRoutes,
  projectRoutes,
  sessionRoutes,
  chatRoutes,
  workspaceRoutes,
  terminalRoutes,
  skillRoutes,
);

app.use((_req, res) => res.status(404).json({ error: "Not found" }));
app.use(errorMiddleware);

const server = createServer(app).listen(env.PORT, () => {
  console.log(`OpenDevin backend listening on port ${env.PORT}`);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const timeout = setTimeout(() => process.exit(1), 5000).unref();
  server.closeAllConnections();
  server.close(async () => {
    try {
      await prisma.$disconnect();
      clearTimeout(timeout);
      process.exit(0);
    } catch (error) {
      console.error("Backend shutdown failed:", error);
      process.exit(1);
    }
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
