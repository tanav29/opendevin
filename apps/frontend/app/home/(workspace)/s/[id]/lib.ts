import type { ToolActivity } from "@/components/ai-elements/activity";

export type ProvisioningPhase =
  | "pending"
  | "creating"
  | "cloning"
  | "setting-up"
  | "ready"
  | "error"
  | "unavailable";
export type AgentPhase = "queued" | "running" | "idle" | "stopped" | "failed" | "interrupted";
export type VerificationPhase = "pending" | "available" | "failed" | "stopped";
export type LifecycleState = {
  provisioning: ProvisioningPhase;
  agent: AgentPhase;
  verification: VerificationPhase;
  activeTurn: boolean;
  turnKind: "initial" | "chat" | null;
};

export type SessionDetail = {
  id: string;
  title: string;
  status: string;
  sandboxId: string;
  sandboxStatus: string;
  workspacePath: string;
  branch: string;
  model: string;
  plan: string;
  usage: string;
  lastError: string | null;
  projectId: string;
  createdAt: string;
  updatedAt: string;
};

export type SessionStatus = {
  sandboxStatus: string;
  sandboxAvailable: boolean;
  sandboxId: string;
  workspacePath: string;
  lastError: string | null;
  status: string;
  lifecycle: LifecycleState;
  messageVersion: number;
  liveReply?: {
    id: string;
    content: string;
    tools: ToolActivity[];
  } | null;
  commands?: ToolActivity[];
  repo: string | null;
  branch: string;
  createdAt: string;
  model: string;
  plan: { title: string; status: string }[];
  usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  devCommand?: string;
  devPort?: number;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
};

export const PROVISIONING_SANDBOX = new Set(["pending", "creating", "cloning", "setting-up"]);

export function downloadPatch(diff: string, filename: string) {
  const url = URL.createObjectURL(new Blob([diff], { type: "text/x-patch" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
