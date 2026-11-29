import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createPrismaClient> };
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not configured");

const adapter = new PrismaPg({ connectionString: databaseUrl });

function createPrismaClient() {
  return new PrismaClient({ adapter, omit: { projectSession: { messageList: true } } });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();
if (!globalForPrisma.prisma) globalForPrisma.prisma = prisma;
