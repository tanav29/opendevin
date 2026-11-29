import { Router } from "express";
import { fetchGitHubProfile, githubTokenForUser, listUserRepos } from "../lib/github.ts";
import { currentUser } from "../lib/lib.ts";

const router = Router();

router.get("/api/github/repos", async (req, res) => {
  const session = await currentUser(req);
  const token = await githubTokenForUser(session.user.id);
  if (!token) return res.json({ repos: [], needsAuth: true });
  try {
    const repos = await listUserRepos(token);
    return res.json({ repos });
  } catch (e) {
    const status = (e as { status?: number })?.status;
    if (status === 401)
      return res.status(401).json({ error: "GitHub token expired. Sign in again.", repos: [] });
    if (status && status >= 400 && status < 600)
      return res.status(502).json({ error: `GitHub error ${status}`, repos: [] });
    console.error("GitHub repos exception", e);
    return res.status(500).json({ error: "Could not fetch GitHub repos", repos: [] });
  }
});

router.get("/api/me", async (req, res) => {
  const session = await currentUser(req);
  const token = await githubTokenForUser(session.user.id);
  const github = token ? await fetchGitHubProfile(token) : null;
  return res.json({
    user: {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      image: session.user.image ?? null,
    },
    github: github ?? { login: null, avatarUrl: null, profileUrl: null },
  });
});

export default router;
