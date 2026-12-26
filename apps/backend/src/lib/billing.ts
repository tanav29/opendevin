import DodoPayments from "dodopayments";
import { z } from "zod";
import { env, frontendOrigins } from "../config.ts";
import { prisma } from "../db/prisma.ts";
import { HttpError } from "./lib.ts";
import { lockAccount } from "./plans.ts";

const productId = env.DODO_PAYMENTS_PRO_PRODUCT_ID;
const webhookKey = env.DODO_PAYMENTS_WEBHOOK_KEY;
const settingsUrl = frontendOrigins[0]?.match(/^https?:\/\//)
  ? new URL("/home/settings", frontendOrigins[0]).href
  : null;
const dodo =
  env.DODO_PAYMENTS_API_KEY && webhookKey && productId && settingsUrl
    ? new DodoPayments({
        bearerToken: env.DODO_PAYMENTS_API_KEY,
        webhookKey,
        baseURL: null,
        environment: env.DODO_PAYMENTS_ENVIRONMENT,
        timeout: 6_000,
        maxRetries: 0,
      })
    : null;

const billingConfigured = Boolean(dodo);
const MANAGEABLE_STATUSES = ["active", "on_hold", "past_due", "paused"];
const CHECKOUT_MINUTES = 30;

export async function billingStatus(userId: string) {
  const account = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      dodoCustomerId: true,
      subscriptions: {
        where: { status: { in: MANAGEABLE_STATUSES } },
        select: { id: true },
        take: 1,
      },
    },
  });
  return {
    checkoutAvailable: billingConfigured && account.subscriptions.length === 0,
    portalAvailable: billingConfigured && Boolean(account.dodoCustomerId),
  };
}

export async function createCheckout(userId: string) {
  if (!dodo || !productId || !settingsUrl) throw new HttpError(503, "Pro checkout is unavailable.");
  const returnUrl = new URL(settingsUrl);
  returnUrl.searchParams.set("checkout", "returned");
  return prisma.$transaction(
    async (db) => {
      await lockAccount(db, userId);
      const account = await db.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          name: true,
          email: true,
          dodoCustomerId: true,
          dodoCheckoutUrl: true,
          dodoCheckoutExpiresAt: true,
        },
      });
      const subscription = await db.billingSubscription.findFirst({
        where: { userId, status: { in: MANAGEABLE_STATUSES } },
        select: { id: true },
      });
      if (subscription)
        throw new HttpError(409, "Manage your existing Pro subscription in billing.");
      if (
        account.dodoCheckoutUrl &&
        account.dodoCheckoutExpiresAt &&
        account.dodoCheckoutExpiresAt > new Date()
      ) {
        return account.dodoCheckoutUrl;
      }
      const customerId =
        account.dodoCustomerId ??
        (
          await dodo.customers.create(
            { name: account.name, email: account.email },
            { idempotencyKey: `opendevin-customer-${userId}` },
          )
        ).customer_id;
      const expiresAt = new Date(Date.now() + CHECKOUT_MINUTES * 60_000);
      const checkout = {
        customer: { customer_id: customerId },
        product_cart: [{ product_id: productId, quantity: 1 }],
        feature_flags: { allow_customer_editing_email: false },
        return_url: returnUrl.href,
        session_expires_in_minutes: CHECKOUT_MINUTES,
      };
      const session = await dodo.checkoutSessions.create(checkout, {
        idempotencyKey: `opendevin-pro-${userId}-${account.dodoCheckoutExpiresAt?.getTime() ?? "first"}`,
      });
      if (!session.checkout_url)
        throw new HttpError(502, "Dodo Payments did not provide a checkout link.");
      await db.user.update({
        where: { id: userId },
        data: {
          dodoCustomerId: customerId,
          dodoCheckoutUrl: session.checkout_url,
          dodoCheckoutExpiresAt: expiresAt,
        },
      });
      return session.checkout_url;
    },
    { timeout: 15_000 },
  );
}

export async function createBillingPortal(userId: string) {
  if (!dodo || !settingsUrl) throw new HttpError(503, "Billing is unavailable.");
  const { dodoCustomerId } = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { dodoCustomerId: true },
  });
  if (!dodoCustomerId) throw new HttpError(404, "No billing account found.");
  const portal = await dodo.customers.customerPortal.create(dodoCustomerId, {
    return_url: settingsUrl,
  });
  return portal.link;
}

const subscriptionEvent = z.object({
  data: z.object({
    subscription_id: z.string().min(1),
    customer: z.object({ customer_id: z.string().min(1) }),
  }),
});

export async function syncDodoSubscription(body: string, headers: Record<string, string>) {
  if (!dodo) throw new HttpError(503, "Billing is unavailable.");
  let event;
  try {
    event = dodo.webhooks.unwrap(body, { headers });
  } catch {
    throw new HttpError(400, "Invalid Dodo webhook signature or body.");
  }
  if (!event.type?.startsWith("subscription.")) return;
  const parsed = subscriptionEvent.safeParse(event);
  if (!parsed.success) throw new HttpError(400, "Invalid Dodo subscription event.");
  const {
    subscription_id: id,
    customer: { customer_id: customerId },
  } = parsed.data.data;
  const account = await prisma.user.findUnique({
    where: { dodoCustomerId: customerId },
    select: { id: true },
  });
  if (!account) return;

  // Read the current provider state while serialized so retries and out-of-order events are safe.
  await prisma.$transaction(
    async (db) => {
      await lockAccount(db, account.id);
      const subscription = await dodo.subscriptions.retrieve(id);
      if (subscription.customer.customer_id !== customerId) return;
      if (subscription.product_id !== productId) {
        await db.billingSubscription.deleteMany({ where: { id, userId: account.id } });
        return;
      }
      const status = subscription.status;
      await db.billingSubscription.upsert({
        where: { id, userId: account.id },
        create: { id, userId: account.id, status },
        update: { status },
      });
      if (status === "active") {
        await db.user.update({ where: { id: account.id }, data: { dodoCheckoutUrl: null } });
      }
    },
    { timeout: 10_000 },
  );
}
