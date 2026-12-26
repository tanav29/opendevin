import { Toaster } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { PageShell } from "@/components/layout/page-shell";
import { WorkspaceAuth } from "@/components/layout/workspace-auth";
import { SessionNotifications } from "@/components/session-notifications";

export default function WorkspaceLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <WorkspaceAuth>
      <SessionNotifications />
      <AppShell>
        <PageShell>{children}</PageShell>
      </AppShell>
      <Toaster richColors position="bottom-right" />
    </WorkspaceAuth>
  );
}
