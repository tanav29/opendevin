import cors from "cors";
import express from "express";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth/auth.js";
import { LIMITS, env } from "./config.js";
import { errorMiddleware } from "./http.js";
import chatRoutes from "./routes/chat.js";
import githubRoutes from "./routes/github.js";
import projectRoutes from "./routes/projects.js";
import sessionRoutes from "./routes/sessions.js";
import skillRoutes from "./routes/skills.js";
import settingsRoutes from "./routes/settings.js";
import terminalRoutes from "./routes/terminal.js";
import workspaceRoutes from "./routes/workspace.js";

const app = express();

const port = Number(process.env.PORT || 3001);

app.use(cors({ origin: env.FRONTEND_ORIGINS.split(", "), credentials: true }));
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(express.json({ limit: LIMITS.routerJsonLimit }));
app.get("/api/health", (req, res) => res.json({ ok: true }));
app.get("/", (req, res) => res.json({ name: "OpenDevin API", ok: true }));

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

app.use((req, res) => res.status(404).json({ error: "Not found" }));
app.use(errorMiddleware);

app.listen(port, (error) => {
  if (error) throw error;
  console.log(`API listening on http://localhost:${port}`);
});

export default app;
