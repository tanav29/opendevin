import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { env } from "../config.ts";
import { HttpError } from "./lib.ts";
import { accountPlan, MANAGED_MODEL, managedModelConfigured, managedModelId } from "./plans.ts";

const openRouter = createOpenRouter({ apiKey: env.OPENROUTER_API_KEY });
const emulator = createOpenAI({ baseURL: "http://127.0.0.1:4000/v1", apiKey: "test" });
const managedProvider = managedModelConfigured
  ? createOpenAI({ baseURL: env.PRO_MODEL_BASE_URL?.trim(), apiKey: env.PRO_MODEL_API_KEY?.trim() })
  : null;

export async function resolveModel(userId: string, preference: string) {
  if (
    preference === MANAGED_MODEL &&
    managedProvider &&
    managedModelId &&
    (await accountPlan(userId)) === "pro"
  ) {
    return managedProvider.chat(managedModelId);
  }
  const id = preference && preference !== MANAGED_MODEL ? preference : env.MODEL;
  if (env.NODE_ENV === "test") return emulator.chat(id);
  if (!env.OPENROUTER_API_KEY) throw new HttpError(503, "The OpenRouter model is unavailable.");
  return openRouter.chat(id);
}
