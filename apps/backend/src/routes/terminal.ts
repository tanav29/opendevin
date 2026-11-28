import { ApiClient, ConnectionConfig } from "e2b";
import { Router } from "express";
import { WORKSPACE_PATH } from "../config.ts";
import { HttpError, ownedSession, routeParam } from "../lib/lib.ts";

const router = Router();

router.post("/api/sessions/:id/terminal", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const owner = await ownedSession(req, routeParam(req, "id"));
  if (
    owner.archivedAt ||
    owner.sandboxStatus !== "ready" ||
    !owner.sandboxId ||
    req.body?.sandboxId !== owner.sandboxId
  ) {
    throw new HttpError(409, "The workspace changed or is unavailable.");
  }

  try {
    // The high-level SDK strips the envd credential from sandbox info.
    const connection = new ConnectionConfig({ requestTimeoutMs: 5_000 });
    const { data } = await new ApiClient(connection).api.POST("/v2/sandboxes/{sandboxID}/connect", {
      params: { path: { sandboxID: owner.sandboxId } },
      body: {},
      signal: connection.getSignal(),
    });
    if (!data?.envdAccessToken || !data.envdVersion) {
      throw new Error("Sandbox credentials unavailable");
    }
    return res.json({
      sandboxId: owner.sandboxId,
      sandboxDomain: data.domain || connection.domain,
      envdVersion: data.envdVersion,
      envdAccessToken: data.envdAccessToken,
      cwd: owner.workspacePath || WORKSPACE_PATH,
    });
  } catch {
    throw new HttpError(503, "Terminal unavailable. Check that the sandbox is running.");
  }
});

export default router;
