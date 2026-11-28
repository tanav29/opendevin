import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  BETTER_AUTH_SECRET: z.string(),
  BETTER_AUTH_URL: z.string(),
  FRONTEND_ORIGINS: z.string().optional(),
  PORT: z.string(),
  GITHUB_CLIENT_ID: z.string(),
  GITHUB_CLIENT_SECRET: z.string(),
  MODEL: z.string(),
  OPENROUTER_API_KEY: z.string(),
  E2B_API_KEY: z.string(),
  EXA_API_KEY: z.string(),
});

export const env = envSchema.parse(process.env);

export const WORKSPACE_PATH = "/home/user/workspace";
export const SANDBOX_TIMEOUT_MS = 60 * 60 * 1000;

export const TOOL_LOG_MAX_MESSAGES = 60;
export const DIFF_MAX_BYTES = 100_000;
export const MAX_UNTRACKED_FILES = 100;

export function isChatEmulated(): boolean {
  return (
    process.env.NODE_ENV === "development" || process.env.TESTING?.trim().toLowerCase() === "true"
  );
}

export function resolveChatModel() {
  const raw = env.MODEL.trim() || "openai/gpt-4o-mini";
  return { modelId: raw.includes("/") ? raw : `openai/${raw}`, apiKey: env.OPENROUTER_API_KEY };
}

export const FRONTEND_ORIGINS = [
  ...new Set(
    [
      "http://localhost:3000",
      "https://opendevin.vercel.app",
      process.env.FRONTEND_URL,
      env.FRONTEND_ORIGINS,
    ]
      .filter(Boolean)
      .join(",")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  ),
];

export const LIMITS = {
  messageChars: 20_000,
  replyChars: 100_000,
  fileReadChars: 100_000,
  fileWriteChars: 200_000,
  toolFileReadChars: 12_000,
  toolStdoutChars: 12_000,
  toolStderrChars: 4_000,
  setupScriptChars: 2_000,
  routerJsonLimit: "1mb",
} as const;
