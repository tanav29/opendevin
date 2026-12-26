"use client";

import Link from "next/link";
import { createContext, useContext } from "react";
import { useMutation } from "@tanstack/react-query";
import { IconBrandGithub, IconCode, IconRefresh } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSession, type Me } from "@/hooks/use-session";
import { api } from "@/lib/api";

const WorkspaceUserContext = createContext<Me | null>(null);

export function useWorkspaceUser() {
  const user = useContext(WorkspaceUserContext);
  if (!user) throw new Error("useWorkspaceUser must be used inside WorkspaceAuth");
  return user;
}

export function WorkspaceAuth({ children }: { children: React.ReactNode }) {
  const auth = useSession();
  const signIn = useMutation({
    mutationFn: async () => {
      const result = await api<{ url?: string }>("/api/auth/sign-in/social", {
        method: "POST",
        body: JSON.stringify({ provider: "github", callbackURL: window.location.href }),
      });
      if (!result.url) throw new Error("Could not start sign in. Please try again.");
      return result.url;
    },
    onSuccess: (url) => {
      window.location.href = url;
    },
  });

  if (auth.status === "signed-in") {
    return (
      <WorkspaceUserContext.Provider value={auth.data}>{children}</WorkspaceUserContext.Provider>
    );
  }

  if (auth.status === "signed-out") {
    return (
      <main className="min-h-svh bg-background">
        <Dialog open>
          <DialogContent showCloseButton={false} className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Sign in to OpenDevin</DialogTitle>
              <DialogDescription>Continue with GitHub to access your workspace.</DialogDescription>
            </DialogHeader>
            <Button onClick={() => signIn.mutate()} disabled={signIn.isPending} className="w-full">
              <IconBrandGithub className="size-4" />
              {signIn.isPending ? "Connecting to GitHub…" : "Continue with GitHub"}
            </Button>
            {signIn.isError && (
              <p role="alert" className="text-sm text-destructive">
                Could not start sign in. Please try again.
              </p>
            )}
            <Link
              href="/"
              className="text-center text-sm text-muted-foreground hover:text-foreground"
            >
              Back to home
            </Link>
          </DialogContent>
        </Dialog>
      </main>
    );
  }

  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-6">
      <div className="flex max-w-sm flex-col items-center text-center">
        <div className="mb-5 flex size-11 items-center justify-center rounded-xl border bg-card shadow-sm">
          <IconCode className="size-5 text-muted-foreground" />
        </div>
        {auth.status === "checking" ? (
          <>
            <p className="font-serif text-lg font-medium">OpenDevin</p>
            <p role="status" className="mt-2 text-sm text-muted-foreground">
              Checking your session…
            </p>
          </>
        ) : (
          <>
            <h1 className="font-serif text-lg font-medium">OpenDevin is temporarily unavailable</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              We couldn&apos;t verify your session. Check your connection and try again.
            </p>
            <Button
              className="mt-5"
              size="sm"
              variant="outline"
              onClick={() => void auth.refetch()}
            >
              <IconRefresh className="size-4" /> Try again
            </Button>
          </>
        )}
      </div>
    </main>
  );
}
