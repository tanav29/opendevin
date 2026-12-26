import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { APICallError, RetryError, type LanguageModel } from "ai";
import { z } from "zod";
import { env } from "../config.ts";
import { prisma } from "../db/prisma.ts";
import type { ModelProvider } from "../generated/prisma/client.ts";
import {
  chatgptAccessToken,
  chatgptEnabled,
  chatgptModels,
  fetchChatgptResponse,
  revokeChatgptConnection,
} from "./chatgpt-provider.ts";
import { HttpError } from "./lib.ts";
import {
  compatibleBaseUrl,
  fetchCompatibleProvider,
  openCredential,
  sealCredential,
} from "./provider-http.ts";

const freeId = "free";
const legacyId = "openrouter";
const freeModel = env.FREE_PROVIDER_MODEL || env.MODEL;
const freeAvailable = Boolean(
  env.FREE_PROVIDER_BASE_URL || env.OPENROUTER_API_KEY || env.NODE_ENV === "test",
);
const providerSummaryFields = {
  id: true,
  kind: true,
  name: true,
  model: true,
  baseUrl: true,
  oauthEmail: true,
} as const;

function providerSummary(provider: Pick<ModelProvider, keyof typeof providerSummaryFields>) {
  return {
    id: provider.id,
    kind: provider.kind,
    name: provider.name,
    model: provider.model,
    baseUrl: provider.baseUrl,
    email: provider.oauthEmail,
    available: Boolean(provider.model),
  };
}

export async function getProviderSettings(userId: string) {
  const [user, records] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { defaultProviderId: true, defaultModel: true },
    }),
    prisma.modelProvider.findMany({
      where: { userId },
      select: providerSummaryFields,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  const providers = [
    providerSummary({
      id: freeId,
      name: "Free",
      kind: "free",
      model: freeModel,
      baseUrl: null,
      oauthEmail: null,
    }),
  ];
  providers[0].available = freeAvailable;
  const legacyAvailable = Boolean(env.OPENROUTER_API_KEY || env.NODE_ENV === "test");
  if (user.defaultModel && legacyAvailable) {
    providers.push(
      providerSummary({
        id: legacyId,
        name: "OpenRouter",
        kind: "legacy",
        model: user.defaultModel,
        baseUrl: null,
        oauthEmail: null,
      }),
    );
  }
  providers.push(...records.map(providerSummary));
  const preferred =
    user.defaultProviderId || (user.defaultModel && legacyAvailable ? legacyId : freeId);
  return {
    providers,
    defaultProviderId: providers.some((provider) => provider.id === preferred) ? preferred : freeId,
    chatgptEnabled,
  };
}

const compatibleProviderInput = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().trim().min(1).max(2000),
  model: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\s\p{C}]+$/u),
  apiKey: z
    .string()
    .trim()
    .max(4096)
    .regex(/^[!-~]*$/)
    .default(""),
});

export async function addCompatibleProvider(userId: string, input: unknown) {
  const parsed = compatibleProviderInput.safeParse(input);
  if (!parsed.success)
    throw new HttpError(
      400,
      "Enter a name, valid API base URL, and a model ID without spaces. Check the API key if provided.",
    );
  const { name, model, baseUrl, apiKey } = parsed.data;
  const record = await prisma.modelProvider.create({
    data: {
      userId,
      kind: "compatible",
      name,
      model,
      baseUrl: compatibleBaseUrl(baseUrl),
      credential: apiKey ? await sealCredential(apiKey) : null,
    },
    select: providerSummaryFields,
  });
  return providerSummary(record);
}

async function ownedProvider(userId: string, id: string) {
  const provider = await prisma.modelProvider.findFirst({ where: { id, userId } });
  if (!provider) throw new HttpError(404, "Provider connection not found.");
  return provider;
}

export async function getChatgptModelChoices(userId: string, id: string) {
  const provider = await ownedProvider(userId, id);
  if (provider.kind !== "chatgpt")
    throw new HttpError(400, "This provider uses a configured model ID.");
  try {
    return await chatgptModels(await chatgptAccessToken(provider));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "Could not load ChatGPT models. Try again.");
  }
}

export async function saveDefaultProvider(userId: string, id: string, model: string | undefined) {
  const { providers } = await getProviderSettings(userId);
  const provider = providers.find((item) => item.id === id);
  if (!provider) throw new HttpError(404, "Provider connection not found.");
  if (provider.kind === "chatgpt") {
    if (!model) throw new HttpError(400, "Choose a ChatGPT model.");
    const models = await getChatgptModelChoices(userId, id);
    if (!models.some((item) => item.id === model))
      throw new HttpError(400, "Choose an available ChatGPT model.");
  } else if (!provider.available) {
    throw new HttpError(503, "This provider is unavailable.");
  }

  await prisma.$transaction(async (tx) => {
    // Lock the user first, matching removal, so a deleted connection cannot become the default.
    await tx.user.update({ where: { id: userId }, data: { defaultProviderId: id } });
    if (provider.kind === "free" || provider.kind === "legacy") return;
    const { count } = await tx.modelProvider.updateMany({
      where: { id, userId },
      data: { model: provider.kind === "chatgpt" ? model : provider.model },
    });
    if (!count) throw new HttpError(404, "Provider connection not found.");
  });
  return getProviderSettings(userId);
}

export async function removeProvider(userId: string, id: string) {
  const provider = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    await tx.user.updateMany({
      where: { id: userId, defaultProviderId: id },
      data: { defaultProviderId: freeId },
    });
    const provider = await tx.modelProvider.findFirst({ where: { id, userId } });
    if (!provider) throw new HttpError(404, "Provider connection not found.");
    return tx.modelProvider.delete({ where: { id, userId } });
  });
  return { revoked: provider.kind !== "chatgpt" || (await revokeChatgptConnection(provider)) };
}

export async function selectNewSessionProvider(userId: string, id?: string) {
  const { providers, defaultProviderId } = await getProviderSettings(userId);
  const provider = providers.find((item) => item.id === (id ?? defaultProviderId));
  if (!provider) throw new HttpError(400, "Choose one of your connected providers.");
  if (!provider.available)
    throw new HttpError(
      503,
      "This provider is unavailable. Choose another provider or check Settings.",
    );
  return { providerId: provider.id, model: provider.model };
}

export type SessionModel = {
  model: LanguageModel;
  chatgpt?: true;
  emulated?: true;
  credential?: string;
};

export function sessionModelId(providerId: string, model: string) {
  return model || (providerId === freeId ? freeModel : env.MODEL);
}

function compatibleChat(baseURL: string, model: string, credential: string, guarded: boolean) {
  const chatFetch: typeof fetch = (input, init) => {
    if (credential)
      return (guarded ? fetchCompatibleProvider : fetch)(input, { ...init, redirect: "error" });
    const headers = new Headers(init?.headers);
    headers.delete("Authorization");
    return (guarded ? fetchCompatibleProvider : fetch)(input, {
      ...init,
      headers,
      redirect: "error",
    });
  };
  return createOpenAI({ baseURL, apiKey: credential || "unused", fetch: chatFetch }).chat(model);
}

export async function resolveSessionModel(
  userId: string,
  providerId: string,
  model: string,
): Promise<SessionModel> {
  if (providerId === freeId || providerId === legacyId || !providerId) {
    const legacy = providerId !== freeId;
    const modelId = sessionModelId(providerId, model);
    if (env.NODE_ENV === "test") {
      return {
        model: createOpenAI({ baseURL: "http://127.0.0.1:4000/v1", apiKey: "test" }).chat(modelId),
        emulated: true,
      };
    }
    if (!legacy && env.FREE_PROVIDER_BASE_URL) {
      const credential = env.FREE_PROVIDER_API_KEY;
      return {
        model: compatibleChat(env.FREE_PROVIDER_BASE_URL, modelId, credential, false),
        credential,
      };
    }
    if (!env.OPENROUTER_API_KEY)
      throw new HttpError(503, "This session's shared provider is unavailable.");
    return {
      model: createOpenRouter({ apiKey: env.OPENROUTER_API_KEY }).chat(modelId),
      credential: env.OPENROUTER_API_KEY,
    };
  }

  const provider = await prisma.modelProvider.findFirst({ where: { id: providerId, userId } });
  if (!provider)
    throw new HttpError(
      503,
      "This session's provider was disconnected. Choose a connected provider for a new session.",
    );
  if (provider.kind === "chatgpt") {
    const credential = await chatgptAccessToken(provider);
    return {
      model: createOpenAI({ apiKey: credential, fetch: fetchChatgptResponse }).responses(model),
      chatgpt: true,
      credential,
    };
  }
  const credential = provider.credential ? await openCredential(provider.credential) : "";
  return { model: compatibleChat(provider.baseUrl!, model, credential, true), credential };
}

export function safeProviderError(error: unknown) {
  if (RetryError.isInstance(error)) return safeProviderError(error.lastError);
  if (!APICallError.isInstance(error)) return error;
  switch (error.statusCode) {
    case 401:
    case 403:
      return new Error("The model provider denied access. Check the connection in Providers.");
    case 429:
      return new Error("The model provider reached a usage limit. Check your plan or retry later.");
    default:
      return new Error(
        "The model provider could not complete the request. Check the connection or retry.",
      );
  }
}
