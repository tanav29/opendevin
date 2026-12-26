import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { env, frontendOrigins } from "../config.ts";
import { prisma } from "../db/prisma.ts";
import type { ModelProvider } from "../generated/prisma/client.ts";
import { HttpError } from "./lib.ts";
import { openCredential, providerRequestTimeout, sealCredential } from "./provider-http.ts";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const planScope = "chatgpt.tokens.use.direct";
const callbackPath = "/api/settings/providers/chatgpt/callback";
const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
const backendUrl = new URL(env.BETTER_AUTH_URL);
const localRegistration =
  !env.CHATGPT_CLIENT_ID &&
  Boolean(env.CHATGPT_LOCAL_HOST_ID) &&
  backendUrl.protocol === "http:" &&
  backendUrl.hostname === "127.0.0.1";
export const chatgptEnabled = Boolean(env.CHATGPT_CLIENT_ID || localRegistration);

const pendingSchema = z.object({
  verifier: z.string(),
  nonce: z.string(),
  origin: z.string(),
  providerId: z.string(),
  clientId: z.string(),
});
const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
  earliest_refresh_at: z.number().optional(),
  scope: z.string(),
  id_token: z.string().optional(),
});

function randomValue() {
  return randomBytes(32).toString("base64url");
}

export async function beginChatgptConnection(
  userId: string,
  sessionId: string,
  origin: string,
  providerId: string,
) {
  if (!chatgptEnabled) throw new HttpError(503, "ChatGPT sign-in is unavailable on this server.");
  if (!frontendOrigins.includes(origin)) throw new HttpError(400, "Invalid settings origin.");
  const provider = providerId
    ? await prisma.modelProvider.findFirst({
        where: { id: providerId, userId, kind: "chatgpt" },
        select: { oauthClientId: true, oauthEmail: true },
      })
    : null;
  if (providerId && !provider?.oauthClientId)
    throw new HttpError(404, "ChatGPT connection not found.");

  const identifier = `chatgpt:${sessionId}`;
  const state = randomValue();
  const verifier = randomValue();
  const nonce = randomValue();
  const clientId = provider?.oauthClientId || env.CHATGPT_CLIENT_ID || "dynamic_agent_client";
  await prisma.verification.deleteMany({
    where: { identifier: { startsWith: "chatgpt:" }, expiresAt: { lt: new Date() } },
  });
  await prisma.verification.create({
    data: {
      id: state,
      identifier,
      value: JSON.stringify({ verifier, nonce, origin, providerId, clientId }),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });
  const authorize = new URL(`${issuer}/api/accounts/authorize`);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: new URL(callbackPath, backendUrl).href,
    response_type: "code",
    scope: `openid profile email offline_access resource.invoke ${planScope}`,
    resource,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  if (localRegistration) authorize.searchParams.set("ext_agent_host_id", env.CHATGPT_LOCAL_HOST_ID);
  if (clientId === "dynamic_agent_client")
    authorize.searchParams.set("agent_name_hint", "OpenDevin");
  if (provider?.oauthEmail) authorize.searchParams.set("login_hint", provider.oauthEmail);
  return authorize.href;
}

function oauthPost(path: string, clientId: string, body: URLSearchParams) {
  const headers = new Headers();
  if (env.CHATGPT_CLIENT_SECRET && clientId === env.CHATGPT_CLIENT_ID) {
    const escape = (value: string) => new URLSearchParams({ value }).toString().slice(6);
    const auth = Buffer.from(`${escape(clientId)}:${escape(env.CHATGPT_CLIENT_SECRET)}`).toString(
      "base64",
    );
    headers.set("Authorization", `Basic ${auth}`);
  } else {
    body.set("client_id", clientId);
  }
  return fetch(`${issuer}/api/accounts/oauth/${path}`, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(providerRequestTimeout),
  });
}

async function requestTokens(clientId: string, values: Record<string, string>) {
  const response = await oauthPost("token", clientId, new URLSearchParams({ ...values, resource }));
  if (!response.ok) {
    throw new HttpError(
      response.status >= 500 ? 502 : 403,
      "OpenAI could not authorize the connection. Sign in again.",
    );
  }
  const tokens = tokensSchema.parse(await response.json());
  if (!tokens.scope.split(/\s+/).includes(planScope)) {
    throw new HttpError(403, "Allow ChatGPT plan usage when signing in to use this provider.");
  }
  return tokens;
}

async function storedTokens(tokens: z.infer<typeof tokensSchema>) {
  return {
    credential: await sealCredential(tokens.access_token),
    refreshToken: await sealCredential(tokens.refresh_token),
    accessTokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000),
    refreshAfter: tokens.earliest_refresh_at ? new Date(tokens.earliest_refresh_at * 1000) : null,
  };
}

const catalogSchema = z.object({
  models: z.array(
    z.object({
      slug: z.string().min(1).max(200),
      display_name: z.string(),
      visibility: z.string(),
    }),
  ),
});

export async function chatgptModels(token: string) {
  const response = await fetch(`${resource}/models`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(providerRequestTimeout),
  });
  if (!response.ok) {
    throw new HttpError(
      502,
      response.status === 401 || response.status === 403
        ? "OpenAI denied access to your models. Reconnect your ChatGPT account."
        : "Could not load ChatGPT models. Try again.",
    );
  }
  const catalog = catalogSchema.safeParse(await response.json());
  if (!catalog.success) throw new HttpError(502, "OpenAI returned an invalid model list.");
  return catalog.data.models
    .filter((model) => model.visibility === "list")
    .map((model) => ({
      id: model.slug,
      name: model.display_name || model.slug,
    }));
}

export async function finishChatgptConnection(
  userId: string,
  sessionId: string,
  params: { state?: unknown; code?: unknown; client_id?: unknown },
) {
  const { state, code, client_id } = params;
  if (typeof state !== "string" || !/^[\w-]{43}$/.test(state)) {
    throw new HttpError(400, "Invalid ChatGPT sign-in attempt.");
  }
  const where = { id: state, identifier: `chatgpt:${sessionId}`, expiresAt: { gt: new Date() } };
  const pending = await prisma.verification.findFirst({ where });
  if (!pending || !(await prisma.verification.deleteMany({ where })).count) {
    throw new HttpError(400, "ChatGPT sign-in expired. Start again in Settings.");
  }
  const { origin, verifier, nonce, providerId, clientId } = pendingSchema.parse(
    JSON.parse(pending.value),
  );
  const returnUrl = new URL("/home/settings", origin);
  if (typeof code !== "string" || !code) {
    returnUrl.searchParams.set("chatgpt", "cancelled");
    return returnUrl.href;
  }
  try {
    const issuedClient = clientId === "dynamic_agent_client" ? client_id : clientId;
    if (
      typeof issuedClient !== "string" ||
      !issuedClient ||
      issuedClient === "dynamic_agent_client" ||
      (client_id !== undefined && issuedClient !== client_id)
    ) {
      throw new HttpError(400, "OpenAI returned an unexpected client ID.");
    }
    const tokens = await requestTokens(issuedClient, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: new URL(callbackPath, backendUrl).href,
    });
    if (!tokens.id_token) throw new HttpError(400, "OpenAI did not return a verified identity.");
    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      issuer,
      audience: issuedClient,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "sub", "nonce"],
      clockTolerance: 10,
    });
    if (payload.nonce !== nonce) throw new HttpError(400, "Invalid ChatGPT sign-in response.");
    const data = {
      ...(await storedTokens(tokens)),
      oauthClientId: issuedClient,
      oauthSubject: payload.sub,
      oauthEmail: typeof payload.email === "string" ? payload.email : null,
    };
    if (providerId) {
      const { count } = await prisma.modelProvider.updateMany({
        where: { id: providerId, userId, kind: "chatgpt", oauthSubject: payload.sub },
        data,
      });
      if (!count) throw new HttpError(403, "Sign in with the connected ChatGPT account.");
    } else {
      const models = await chatgptModels(tokens.access_token).catch(() => []);
      await prisma.modelProvider.create({
        data: {
          ...data,
          userId,
          kind: "chatgpt",
          name: "ChatGPT",
          model: models[0]?.id ?? "",
        },
      });
    }
    returnUrl.searchParams.set("chatgpt", "connected");
  } catch (error) {
    const reason = error instanceof HttpError && error.status === 403 ? "permission" : "error";
    returnUrl.searchParams.set("chatgpt", reason);
  }
  return returnUrl.href;
}

export async function chatgptAccessToken(provider: ModelProvider) {
  const usableCredential = (record: ModelProvider) => {
    const now = Date.now();
    const refreshWindow = (record.refreshAfter?.getTime() ?? 0) > now ? 0 : 60_000;
    return (record.accessTokenExpiresAt?.getTime() ?? 0) > now + refreshWindow
      ? record.credential
      : null;
  };
  const credential = usableCredential(provider);
  if (credential) return openCredential(credential);

  // The token rotates. Serialize refreshes across processes using the row lock.
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ModelProvider" WHERE id = ${provider.id} FOR UPDATE`;
      const current = await tx.modelProvider.findUnique({ where: { id: provider.id } });
      const refreshed = current && usableCredential(current);
      if (refreshed) return openCredential(refreshed);
      if (!current?.oauthClientId || !current.refreshToken) {
        throw new HttpError(503, "Reconnect your ChatGPT account in Providers.");
      }
      const tokens = await requestTokens(current.oauthClientId, {
        grant_type: "refresh_token",
        refresh_token: await openCredential(current.refreshToken),
      });
      await tx.modelProvider.update({
        where: { id: current.id },
        data: await storedTokens(tokens),
      });
      return tokens.access_token;
    },
    { timeout: providerRequestTimeout + 3_000 },
  );
}

// The AI SDK version in use emits flat tools. ChatGPT plan usage requires namespaced tools.
export const fetchChatgptResponse: typeof fetch = (input, init) => {
  if (typeof init?.body !== "string") return fetch(input, { ...init, redirect: "error" });
  const request = JSON.parse(init.body) as {
    tools?: unknown[];
    input: { type?: string; namespace?: string }[];
  };
  if (request.tools?.length) {
    request.tools = [
      {
        type: "namespace",
        name: "workspace",
        description: "Tools for the coding workspace",
        tools: request.tools,
      },
    ];
  }
  for (const item of request.input) {
    if (item.type === "function_call") item.namespace = "workspace";
  }
  return fetch(input, { ...init, body: JSON.stringify(request), redirect: "error" });
};

export async function revokeChatgptConnection(provider: ModelProvider) {
  if (!provider.refreshToken || !provider.oauthClientId) return true;
  try {
    const response = await oauthPost(
      "revoke",
      provider.oauthClientId,
      new URLSearchParams({
        token: await openCredential(provider.refreshToken),
        token_type_hint: "refresh_token",
      }),
    );
    return response.ok;
  } catch {
    return false;
  }
}
