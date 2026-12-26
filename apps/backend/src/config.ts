import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  BETTER_AUTH_SECRET: z.string(),
  BETTER_AUTH_URL: z.string(),
  FRONTEND_ORIGINS: z.string(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  GITHUB_CLIENT_ID: z.string(),
  GITHUB_CLIENT_SECRET: z.string(),
  MODEL: z.string(),
  OPENROUTER_API_KEY: z.string(),
  E2B_API_KEY: z.string(),
  EXA_API_KEY: z.string().optional(),
  DODO_PAYMENTS_API_KEY: z.string().optional(),
  DODO_PAYMENTS_WEBHOOK_KEY: z.string().optional(),
  DODO_PAYMENTS_PRO_PRODUCT_ID: z.string().optional(),
  DODO_PAYMENTS_ENVIRONMENT: z.enum(["test_mode", "live_mode"]).default("test_mode"),
  PRO_MODEL_ID: z.string().optional(),
  PRO_MODEL_BASE_URL: z.string().optional(),
  PRO_MODEL_API_KEY: z.string().optional(),
});

export const env = envSchema.parse(process.env);

export const WORKSPACE_PATH = "/home/user/workspace";
export const SANDBOX_TIMEOUT_MS = 60 * 60 * 1000;

export const TOOL_LOG_MAX_MESSAGES = 60;
export const DIFF_MAX_BYTES = 100_000;
export const MAX_UNTRACKED_FILES = 100;

export const frontendOrigins = env.FRONTEND_ORIGINS.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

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
