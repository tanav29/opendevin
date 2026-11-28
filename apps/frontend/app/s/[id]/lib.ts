import type { ToolActivity } from "@/components/ai-elements/activity";
export { API } from "@/lib/api";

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
  checkpointError?: string | null;
  sandboxStatus: string;
  sandboxAvailable: boolean;
  sandboxId: string;
  workspacePath: string;
  lastError: string | null;
  status: string;
  lifecycle: LifecycleState;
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

export type SidebarSession = {
  id: string;
  title: string;
  status: string;
  sandboxStatus: string;
  branch: string;
  updatedAt: string;
  projectId: string;
  project: { id: string; repo: string };
};

export const PROVISIONING_SANDBOX = new Set(["pending", "creating", "cloning", "setting-up"]);

export function isWorking(status: string, sandboxStatus: string, agent?: AgentPhase) {
  return (
    status === "running" ||
    status === "queued" ||
    agent === "running" ||
    agent === "queued" ||
    PROVISIONING_SANDBOX.has(sandboxStatus)
  );
}

export function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
