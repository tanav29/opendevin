import { Toaster } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { SessionNotifications } from "@/components/session-notifications";

export default function WorkspaceLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <SessionNotifications />
      <AppShell>{children}</AppShell>
      <Toaster richColors position="bottom-right" />
    </>
  );
}
