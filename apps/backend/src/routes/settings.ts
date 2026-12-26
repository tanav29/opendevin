import { Router } from "express";
import { prisma } from "../db/prisma.ts";
import { currentUser, HttpError, routeParam } from "../lib/lib.ts";
import { githubRequest, githubTokenForUser } from "../lib/github.ts";
import { beginChatgptConnection, finishChatgptConnection } from "../lib/chatgpt-provider.ts";
import {
  addCompatibleProvider,
  getChatgptModelChoices,
  getProviderSettings,
  removeProvider,
  saveDefaultProvider,
} from "../lib/providers.ts";
import { z } from "zod";

const router = Router();
const providerChoice = z.object({
  providerId: z.string().min(1).max(200),
  model: z.string().min(1).max(200).optional(),
});

router.get("/api/settings/providers", async (req, res) => {
  const { user } = await currentUser(req);
  res.set("Cache-Control", "no-store").json(await getProviderSettings(user.id));
});
router.put("/api/settings/providers/default", async (req, res) => {
  const { user } = await currentUser(req);
  const result = providerChoice.safeParse(req.body);
  if (!result.success) throw new HttpError(400, "Choose a provider and model.");
  res.json(await saveDefaultProvider(user.id, result.data.providerId, result.data.model));
});
router.post("/api/settings/providers", async (req, res) => {
  const { user } = await currentUser(req);
  res.status(201).json(await addCompatibleProvider(user.id, req.body));
});
router.get("/api/settings/providers/:id/models", async (req, res) => {
  const { user } = await currentUser(req);
  res
    .set("Cache-Control", "no-store")
    .json(await getChatgptModelChoices(user.id, routeParam(req, "id")));
});
router.delete("/api/settings/providers/:id", async (req, res) => {
  const { user } = await currentUser(req);
  res.json(await removeProvider(user.id, routeParam(req, "id")));
});
router.post("/api/settings/providers/chatgpt/start", async (req, res) => {
  const { user, session } = await currentUser(req);
  const providerId = z.string().max(200).default("").safeParse(req.body?.providerId);
  if (!providerId.success) throw new HttpError(400, "Invalid ChatGPT connection.");
  const url = await beginChatgptConnection(
    user.id,
    session.id,
    req.get("Origin") ?? "",
    providerId.data,
  );
  res.set("Cache-Control", "no-store").json({ url });
});
router.get("/api/settings/providers/chatgpt/callback", async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const { user, session } = await currentUser(req);
  res.redirect(303, await finishChatgptConnection(user.id, session.id, req.query));
});
router.get("/api/settings/usage", async (req, res) => {
  const { user } = await currentUser(req);
  const [projects, sessions] = await Promise.all([
    prisma.project.count({ where: { userId: user.id } }),
    prisma.projectSession.findMany({
      where: { project: { userId: user.id } },
      select: { usage: true },
    }),
  ]);
  let recordedSessions = 0,
    tokens = 0;
  for (const session of sessions) {
    try {
      const usage = JSON.parse(session.usage);
      if (
        typeof usage.totalTokens === "number" &&
        Number.isFinite(usage.totalTokens) &&
        usage.totalTokens >= 0
      ) {
        tokens += usage.totalTokens;
        recordedSessions++;
      }
    } catch {
      /* Invalid usage is unknown, not zero. */
    }
  }
  res.json({
    projects,
    sessions: sessions.length,
    recordedSessions,
    tokens: recordedSessions ? tokens : null,
  });
});
router.get("/api/settings/github", async (req, res) => {
  const { user } = await currentUser(req);
  const token = await githubTokenForUser(user.id);
  if (!token) return res.json({ status: "disconnected" });
  try {
    const response = await githubRequest("/user", token);
    return res.json({
      status: response.ok ? "connected" : response.status === 401 ? "disconnected" : "unknown",
    });
  } catch {
    return res.json({ status: "unknown" });
  }
});
export default router;
