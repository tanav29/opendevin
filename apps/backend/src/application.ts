import cors from "cors";
import express from "express";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth/auth.js";
import { FRONTEND_ORIGINS, LIMITS } from "./config.js";
import { errorMiddleware } from "./lib.js";
import chatRoutes from "./routes/chat.js";
import githubRoutes from "./routes/github.js";
import projectRoutes from "./routes/projects.js";
import sessionRoutes from "./routes/sessions.js";
import skillRoutes from "./routes/skills.js";
import settingsRoutes from "./routes/settings.js";
import terminalRoutes from "./routes/terminal.js";
import workspaceRoutes from "./routes/workspace.js";

export function createApp() {
  const app = express().disable("x-powered-by");

  app.use(cors({ origin: FRONTEND_ORIGINS, credentials: true }));
  app.all("/api/auth/*splat", toNodeHandler(auth));
  app.use(express.json({ limit: LIMITS.routerJsonLimit }));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/", (_req, res) => res.json({ name: "OpenDevin API", ok: true }));

  app.use(
    settingsRoutes,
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
  return app;
}
