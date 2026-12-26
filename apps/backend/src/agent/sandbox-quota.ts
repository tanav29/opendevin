import { Sandbox, SandboxNotFoundError } from "e2b";
import { prisma } from "../db/prisma.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { HttpError } from "../lib/lib.ts";
import { accountPlan, lockAccount, SANDBOX_LIMITS } from "../lib/plans.ts";

export async function createSessionWithSandbox(
  userId: string,
  data: Prisma.ProjectSessionUncheckedCreateInput,
) {
  const reserve = () =>
    prisma.$transaction(async (db) => {
      await lockAccount(db, userId);
      await pruneReservations(db.sandboxLease, userId);
      const plan = await accountPlan(userId, db);
      const limit = SANDBOX_LIMITS[plan];
      if ((await db.sandboxLease.count({ where: { userId } })) >= limit) return { limit };

      const session = await db.projectSession.create({ data });
      const lease = await db.sandboxLease.create({
        data: { userId, sessionId: session.id, expiresAt: new Date(Date.now() + 2 * 60_000) },
      });
      return { session, leaseId: lease.id };
    });
  const first = await reserve();
  if (first.session) return first;
  await refreshSandboxLeases(userId);
  const second = await reserve();
  if (second.session) return second;
  throw new HttpError(
    409,
    `Your plan allows ${second.limit} concurrent sandboxes. Stop a sandbox in Settings and try again.`,
  );
}

function pruneReservations(
  leases: Pick<Prisma.TransactionClient["sandboxLease"], "deleteMany">,
  userId: string,
) {
  return leases.deleteMany({
    where: { userId, sandboxId: null, expiresAt: { lte: new Date() } },
  });
}

const refreshes = new Map<string, Promise<void>>();

export function refreshSandboxLeases(userId: string) {
  const existing = refreshes.get(userId);
  if (existing) return existing;
  const refresh = reconcileSandboxLeases(userId).finally(() => refreshes.delete(userId));
  refreshes.set(userId, refresh);
  return refresh;
}

async function reconcileSandboxLeases(userId: string) {
  await pruneReservations(prisma.sandboxLease, userId);
  const leases = await prisma.sandboxLease.findMany({
    where: { userId, sandboxId: { not: null } },
    select: { id: true, sandboxId: true },
  });
  // Connections can extend the provider's timeout. Release only on confirmed termination.
  for (let offset = 0; offset < leases.length; offset += 20) {
    await Promise.all(
      leases.slice(offset, offset + 20).map(async ({ id, sandboxId }) => {
        if (!sandboxId) return;
        try {
          await Sandbox.getInfo(sandboxId, { requestTimeoutMs: 4_000 });
        } catch (error) {
          if (error instanceof SandboxNotFoundError) {
            await prisma.sandboxLease.deleteMany({ where: { id, sandboxId } });
          }
        }
      }),
    );
  }
}
