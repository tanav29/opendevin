import { randomUUID } from "node:crypto";
import type { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "./prisma.ts";

type ChatMessage = {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
};

export function chatMessage(
  sessionId: string,
  role: ChatMessage["role"],
  content: string,
  id: string = randomUUID(),
): ChatMessage {
  return { id, sessionId, role, content, createdAt: new Date().toISOString() };
}

export function readMessageList(value: Prisma.JsonValue): ChatMessage[] {
  // The migration and chat writers use the same stored message shape.
  return value as ChatMessage[];
}

type MessageListUpdate = Omit<
  Prisma.ProjectSessionUpdateInput,
  "messageList" | "messageVersion" | "hasAssistant"
>;

export async function updateMessageList(
  sessionId: string,
  update: (messages: ChatMessage[]) => MessageListUpdate,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Read under a row lock so concurrent writers preserve each other's changes.
    const [session] = await tx.$queryRaw<{ messageList: Prisma.JsonValue }[]>`
      SELECT "messageList" FROM "ProjectSession" WHERE id = ${sessionId} FOR UPDATE
    `;
    if (!session) throw new Error("Session no longer exists.");
    const messages = readMessageList(session.messageList);
    const data = update(messages);
    await tx.projectSession.update({
      where: { id: sessionId },
      data: {
        ...data,
        messageList: messages,
        messageVersion: { increment: 1 },
        hasAssistant: messages.some((message) => message.role === "assistant"),
      },
      select: { id: true },
    });
  });
}
