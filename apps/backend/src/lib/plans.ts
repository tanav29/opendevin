import { env } from "../config.ts";
import { prisma } from "../db/prisma.ts";
import type { Prisma } from "../generated/prisma/client.ts";

export const SANDBOX_LIMITS = { free: 5, pro: 20 } as const;

export async function accountPlan(
  userId: string,
  db: Pick<Prisma.TransactionClient, "billingSubscription"> = prisma,
) {
  const active = await db.billingSubscription.findFirst({
    where: { userId, status: "active" },
    select: { id: true },
  });
  return active ? "pro" : "free";
}

// Serializes quota reservations and subscription changes across API replicas.
export async function lockAccount(db: Pick<Prisma.TransactionClient, "$queryRaw">, userId: string) {
  await db.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}

export const MANAGED_MODEL = "pro/managed";
export const managedModelId = env.PRO_MODEL_ID?.trim();
export const managedModelConfigured = Boolean(
  managedModelId && env.PRO_MODEL_BASE_URL?.trim() && env.PRO_MODEL_API_KEY?.trim(),
);
