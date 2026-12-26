import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconExternalLink, IconRefresh } from "@tabler/icons-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";

type Sandbox = {
  id: string;
  session: { id: string; title: string; project: { repo: string } } | null;
  state: "starting" | "running" | "cleanup";
  canStop: boolean;
};

type Plan = {
  plan: "free" | "pro";
  limits: { free: number; pro: number };
  billing: { checkoutAvailable: boolean; portalAvailable: boolean };
  managedModel: { available: boolean; name: string | null; value: string };
  sandboxes: Sandbox[];
};

const sandboxStates = { starting: "Starting", running: "Running", cleanup: "Cleanup pending" };

export function usePlanSettings(userId: string) {
  const [checkoutReturned, setCheckoutReturned] = useState(false);
  useEffect(() => {
    setCheckoutReturned(new URLSearchParams(window.location.search).get("checkout") === "returned");
  }, []);
  const query = useQuery({
    queryKey: ["plan-settings", userId],
    queryFn: () => api<Plan>("/api/settings/plan"),
    refetchInterval: (query) =>
      checkoutReturned && query.state.data?.plan !== "pro" ? 5_000 : 30_000,
    retry: false,
  });
  return { ...query, checkoutReturned };
}

export function PlanSettings({ plan }: { plan: ReturnType<typeof usePlanSettings> }) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const billing = useMutation({
    mutationFn: (action: "checkout" | "portal") =>
      api<{ url: string }>(`/api/billing/${action}`, { method: "POST" }),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const stop = useMutation({
    mutationFn: (sandbox: Sandbox) =>
      api(
        sandbox.session
          ? `/api/sessions/${sandbox.session.id}/kill`
          : `/api/settings/sandboxes/${sandbox.id}/stop`,
        { method: "POST" },
      ),
    onSuccess: () =>
      Promise.all([
        plan.refetch(),
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["project-sessions"] }),
      ]),
  });

  async function stopSandbox(sandbox: Sandbox) {
    if (
      await confirm({
        title: "Stop sandbox?",
        description: sandbox.session
          ? "This ends the running workspace and keeps the session history. Open the session to reconnect later."
          : "This ends the workspace left over from a deleted session.",
        confirmLabel: "Stop sandbox",
        destructive: true,
      })
    )
      stop.mutate(sandbox);
  }

  const data = plan.data;
  if (!data)
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Plan and billing</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {plan.isError ? (
            <p role="alert">
              Could not load your plan.{" "}
              <button className="underline" onClick={() => void plan.refetch()}>
                Retry
              </button>
            </p>
          ) : (
            <p>Loading plan…</p>
          )}
        </CardContent>
      </Card>
    );

  const limit = data.limits[data.plan];
  const occupied = data.sandboxes.length;
  const sandboxes = data.sandboxes.filter(
    (sandbox, index, all) =>
      !sandbox.session ||
      all.findIndex((entry) => entry.session?.id === sandbox.session?.id) === index,
  );
  const pro = data.plan === "pro";

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Plan and billing</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div>
            <p className="font-medium">{pro ? "Pro" : "Free"} plan</p>
            <ul className="mt-1 list-inside list-disc text-muted-foreground">
              <li>{limit} concurrent sandboxes</li>
              <li>OpenRouter models</li>
              {pro && <li>{data.managedModel.name ?? "Managed Chinese model (awaiting setup)"}</li>}
            </ul>
          </div>
          {!pro && (
            <p>
              Pro includes {data.limits.pro} concurrent sandboxes and access to a managed Chinese
              model.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!pro && data.billing.checkoutAvailable && (
              <Button
                size="sm"
                disabled={billing.isPending}
                onClick={() => billing.mutate("checkout")}
              >
                {billing.isPending && billing.variables === "checkout"
                  ? "Opening checkout…"
                  : "Upgrade to Pro"}
                <IconExternalLink aria-hidden="true" />
              </Button>
            )}
            {data.billing.portalAvailable && (
              <Button
                size="sm"
                variant="outline"
                disabled={billing.isPending}
                onClick={() => billing.mutate("portal")}
              >
                {billing.isPending && billing.variables === "portal"
                  ? "Opening billing…"
                  : "Manage billing"}
              </Button>
            )}
          </div>
          {!pro && !data.billing.checkoutAvailable && !data.billing.portalAvailable && (
            <p className="text-muted-foreground">Pro checkout is currently unavailable.</p>
          )}
          {plan.checkoutReturned && !pro && (
            <p role="status" className="text-muted-foreground">
              Your plan updates after Dodo Payments confirms checkout.
            </p>
          )}
          {billing.isError && (
            <p role="alert" className="text-destructive">
              {billing.error.message}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>
              <h2>Active sandboxes</h2>
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {occupied} of {limit} slots in use
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={plan.isFetching}
            onClick={() => void plan.refetch()}
          >
            <IconRefresh aria-hidden="true" /> Refresh
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {plan.isError && (
            <p role="alert" className="text-destructive">
              Could not refresh sandbox usage.
            </p>
          )}
          {sandboxes.length === 0 ? (
            <p className="text-muted-foreground">No active sandboxes.</p>
          ) : (
            <ul className="divide-y rounded-lg border px-3">
              {sandboxes.map((sandbox) => (
                <li key={sandbox.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    {sandbox.session && sandbox.canStop ? (
                      <Link
                        className="block truncate font-medium hover:underline"
                        href={`/home/s/${sandbox.session.id}`}
                      >
                        {sandbox.session.title}
                      </Link>
                    ) : (
                      <p className="truncate font-medium">
                        {sandbox.session?.title ?? "Detached sandbox"}
                      </p>
                    )}
                    <p className="truncate text-xs text-muted-foreground">
                      {sandboxStates[sandbox.state]}
                      {sandbox.session && ` · ${sandbox.session.project.repo}`}
                    </p>
                  </div>
                  {sandbox.canStop && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={stop.isPending}
                      onClick={() => void stopSandbox(sandbox)}
                    >
                      {stop.isPending && stop.variables?.id === sandbox.id
                        ? "Stopping…"
                        : "Stop sandbox"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {stop.isError && (
            <p role="alert" className="text-destructive">
              {stop.error.message}
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}
