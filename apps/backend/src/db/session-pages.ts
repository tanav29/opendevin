import type { Prisma } from "../generated/prisma/client.ts";
import { env } from "../config.ts";
import { HttpError } from "../lib/lib.ts";
import { prisma } from "./prisma.ts";

const PAGE_SIZE = 50;

export async function listSessions(where: Prisma.ProjectSessionWhereInput, before: unknown) {
  if (before !== undefined) {
    if (typeof before !== "string" || before.length > 128)
      throw new HttpError(400, "Invalid session cursor.");
    const [time, id, extra] = before.split("|");
    const updatedAt = new Date(time);
    if (!id || extra !== undefined || !Number.isFinite(updatedAt.getTime()))
      throw new HttpError(400, "Invalid session cursor.");
    where = {
      AND: [where, { OR: [{ updatedAt: { lt: updatedAt } }, { updatedAt, id: { lt: id } }] }],
    };
  }
  const items = await prisma.projectSession.findMany({
    where,
    select: {
      id: true,
      title: true,
      status: true,
      sandboxStatus: true,
      branch: true,
      updatedAt: true,
      createdAt: true,
      projectId: true,
      model: true,
      archivedAt: true,
      project: { select: { id: true, repo: true } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
  });
  const hasMore = items.length > PAGE_SIZE;
  if (hasMore) items.pop();
  const last = items.at(-1);
  return {
    items: items.map((item) => ({ ...item, model: item.model || env.MODEL })),
    nextCursor: hasMore && last ? `${last.updatedAt.toISOString()}|${last.id}` : null,
  };
}
