"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { ProviderSettingsCard } from "@/components/provider-settings";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  notificationKey,
  readNotificationPrefs,
  type NotificationPrefs,
} from "@/components/session-notifications";

export function ExpandedSettings({ userId }: { userId: string }) {
  const usage = useQuery({
    queryKey: ["usage", userId],
    queryFn: () =>
      api<{ projects: number; sessions: number; recordedSessions: number; tokens: number | null }>(
        "/api/settings/usage",
      ),
    retry: false,
  });
  const github = useQuery({
    queryKey: ["github-connection", userId],
    queryFn: () =>
      api<{ status: "connected" | "disconnected" | "unknown" }>("/api/settings/github"),
    retry: false,
  });
  const [prefs, setPrefs] = useState<NotificationPrefs>({ completed: false, failed: false });
  const [permission, setPermission] = useState("unavailable");
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    setPrefs(readNotificationPrefs(userId));
    setPermission("Notification" in window ? Notification.permission : "unavailable");
  }, [userId]);
  const reconnect = useMutation({
    mutationFn: () =>
      api<{ url?: string }>("/api/auth/sign-in/social", {
        method: "POST",
        body: JSON.stringify({
          provider: "github",
          callbackURL: window.location.origin + "/home/settings",
        }),
      }),
    onSuccess: (data) => {
      if (data.url) window.location.href = data.url;
    },
  });
  function changePref(key: keyof NotificationPrefs, checked: boolean) {
    const next = { ...prefs, [key]: checked };
    try {
      localStorage.setItem(notificationKey(userId), JSON.stringify(next));
      setPrefs(next);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }
  return (
    <div className="mt-4 space-y-4">
      <ProviderSettingsCard userId={userId} />
      <Card>
        <CardHeader>
          <CardTitle>Notifications</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            Saved in this browser for this account. Alerts are checked while OpenDevin is open;
            desktop notifications appear when the tab is hidden and permission is granted.
          </p>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={prefs.completed}
              onCheckedChange={(checked) => changePref("completed", checked)}
            />{" "}
            Session completes
          </label>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={prefs.failed}
              onCheckedChange={(checked) => changePref("failed", checked)}
            />{" "}
            Session fails
          </label>
          <p>Browser permission: {permission}</p>
          {permission === "default" && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void Notification.requestPermission().then(setPermission)}
            >
              Enable desktop notifications
            </Button>
          )}
          {permission === "denied" && (
            <p className="text-muted-foreground">
              Allow notifications in your browser site settings.
            </p>
          )}
          {storageError && (
            <p role="alert" className="text-destructive">
              Could not save browser preferences.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Connections</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            GitHub:{" "}
            {github.isPending
              ? "Checking…"
              : github.isError
                ? "Unable to check"
                : github.data.status === "unknown"
                  ? "Unable to verify"
                  : github.data.status === "connected"
                    ? "Connected"
                    : "Disconnected"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => reconnect.mutate()}
              disabled={reconnect.isPending}
            >
              Reconnect GitHub
            </Button>
            <a
              className="inline-flex items-center rounded-lg border px-3 py-1.5 hover:bg-muted"
              href="https://github.com/settings/applications"
              target="_blank"
              rel="noreferrer"
            >
              Manage on GitHub
            </a>
            <Button size="sm" variant="ghost" onClick={() => void github.refetch()}>
              Check again
            </Button>
          </div>
          {reconnect.isError && (
            <p role="alert" className="text-destructive">
              {reconnect.error.message}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Usage</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {usage.isPending ? (
            <p>Loading…</p>
          ) : usage.isError ? (
            <p role="alert">
              Could not load usage.{" "}
              <button className="underline" onClick={() => void usage.refetch()}>
                Retry
              </button>
            </p>
          ) : (
            <>
              <p>Projects: {usage.data.projects.toLocaleString()}</p>
              <p>Sessions: {usage.data.sessions.toLocaleString()}</p>
              <p>
                Recorded tokens:{" "}
                {usage.data.tokens === null ? "Unknown" : usage.data.tokens.toLocaleString()}
              </p>
              <p className="text-muted-foreground">
                Sum of the latest recorded turn in {usage.data.recordedSessions} of{" "}
                {usage.data.sessions} retained sessions, including archived sessions. Earlier turns
                and deleted sessions are not included. Cost is unknown.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
