"use client";

import { IconLogout, IconBrandGithub } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageContainer } from "@/components/layout/page-shell";
import { useWorkspaceUser } from "@/components/layout/workspace-auth";
import { api } from "@/lib/api";
import { ExpandedSettings } from "@/components/expanded-settings";

export default function Settings() {
  const me = useWorkspaceUser();
  const signOut = useMutation({
    mutationFn: () => api("/api/auth/sign-out", { method: "POST" }),
    onSuccess: () => {
      window.location.href = "/";
    },
  });

  const avatar = me.github.avatarUrl || me.user.image;
  const name = me.github.login || me.user.name;
  const profileUrl = me.github.profileUrl;

  return (
    <>
      <PageContainer size="sm" className="py-8">
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            {avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatar} alt="" className="size-10 shrink-0 rounded-full border" />
            ) : (
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full border bg-muted text-sm">
                {(name || "?").slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{name || "…"}</p>
              {me.user.email && (
                <p className="truncate text-xs text-muted-foreground">{me.user.email}</p>
              )}
              {profileUrl && (
                <a
                  href={profileUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <IconBrandGithub className="size-3" /> GitHub profile
                </a>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => signOut.mutate()}
              disabled={signOut.isPending}
            >
              <IconLogout className="size-4" /> Sign out
            </Button>
          </CardContent>
        </Card>
        <ExpandedSettings userId={me.user.id} />
      </PageContainer>
    </>
  );
}
