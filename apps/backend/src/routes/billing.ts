import express, { Router } from "express";
import { LIMITS } from "../config.ts";
import { createBillingPortal, createCheckout, syncDodoSubscription } from "../lib/billing.ts";
import { currentUser, HttpError } from "../lib/lib.ts";

export const dodoWebhook = Router().post(
  "/api/billing/dodo/webhook",
  express.raw({ type: "application/json", limit: LIMITS.routerJsonLimit }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "Expected a JSON webhook body.");
    await syncDodoSubscription(req.body.toString("utf8"), {
      "webhook-id": req.get("webhook-id") ?? "",
      "webhook-timestamp": req.get("webhook-timestamp") ?? "",
      "webhook-signature": req.get("webhook-signature") ?? "",
    });
    res.sendStatus(204);
  },
);

const router = Router();

router.post("/api/billing/checkout", async (req, res) => {
  const { user } = await currentUser(req);
  const url = await createCheckout(user.id).catch(billingError);
  res.json({ url });
});

router.post("/api/billing/portal", async (req, res) => {
  const { user } = await currentUser(req);
  const url = await createBillingPortal(user.id).catch(billingError);
  res.json({ url });
});

function billingError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  console.error("Billing request failed", error instanceof Error ? error.name : "Unknown error");
  throw new HttpError(502, "Dodo Payments is unavailable. Try again shortly.");
}

export default router;
