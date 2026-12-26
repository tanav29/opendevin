"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useConfirm } from "@/components/ui/confirm";
import { api } from "@/lib/api";
import {
  providerLabel,
  providersKey,
  providersPath,
  useProviders,
  type ProviderSettings,
} from "@/hooks/use-providers";

const emptyForm = { name: "", baseUrl: "", apiKey: "", model: "" };
const chatgptFeedback: Record<string, string> = {
  connected: "ChatGPT connected.",
  cancelled: "ChatGPT sign-in was cancelled.",
  permission:
    "ChatGPT could not authorize this connection. Check the account and allow ChatGPT plan usage when you sign in.",
  error: "Could not connect ChatGPT. Try signing in again.",
};

export function ProviderSettingsCard({ userId }: { userId: string }) {
  const query = useProviders(userId);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<{ id: string; model?: string }>();
  const [form, setForm] = useState<typeof emptyForm>();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const providers = query.data?.providers ?? [];
  const selected =
    providers.find((provider) => provider.id === draft?.id) ??
    providers.find((provider) => provider.id === query.data?.defaultProviderId);
  const chatgpt = selected?.kind === "chatgpt";
  const modelQuery = useQuery({
    queryKey: ["provider-models", userId, selected?.id],
    queryFn: ({ signal }) =>
      api<{ id: string; name: string }[]>(`${providersPath}/${selected!.id}/models`, { signal }),
    enabled: chatgpt,
    retry: false,
  });
  const models = modelQuery.data ?? [];
  const preferredModel = (draft?.id === selected?.id ? draft?.model : undefined) ?? selected?.model;
  const model = models.some((item) => item.id === preferredModel) ? preferredModel : models[0]?.id;

  useEffect(() => {
    const url = new URL(window.location.href);
    const status = url.searchParams.get("chatgpt");
    if (!status) return;
    if (Object.hasOwn(chatgptFeedback, status)) {
      setFeedback({ text: chatgptFeedback[status], error: status !== "connected" });
    }
    url.searchParams.delete("chatgpt");
    window.history.replaceState(null, "", url);
  }, []);

  const refresh = () => queryClient.invalidateQueries({ queryKey: providersKey(userId) });
  const reportError = (error: Error) => setFeedback({ text: error.message, error: true });
  const save = useMutation({
    mutationFn: (id: string) =>
      api<ProviderSettings>(`${providersPath}/default`, {
        method: "PUT",
        body: JSON.stringify({ providerId: id, model: chatgpt ? model : undefined }),
      }),
    onMutate: () => setFeedback(undefined),
    onSuccess: (updated) => {
      queryClient.setQueryData(providersKey(userId), updated);
      setDraft(undefined);
      setFeedback({ text: "Default provider saved." });
    },
    onError: reportError,
  });
  const add = useMutation({
    mutationFn: (values: typeof emptyForm) =>
      api<{ id: string }>(providersPath, {
        method: "POST",
        body: JSON.stringify(values),
      }),
    onMutate: () => setFeedback(undefined),
    onSuccess: async ({ id }) => {
      await refresh();
      setDraft({ id });
      setForm(undefined);
      setFeedback({ text: "Provider added." });
    },
    onError: reportError,
  });
  const disconnect = useMutation({
    mutationFn: (id: string) =>
      api<{ revoked: boolean }>(`${providersPath}/${id}`, { method: "DELETE" }),
    onMutate: () => setFeedback(undefined),
    onSuccess: async ({ revoked }) => {
      setDraft(undefined);
      await refresh();
      setFeedback({
        text: revoked
          ? "Provider removed."
          : "Provider removed. You can revoke its access in ChatGPT settings.",
      });
    },
    onError: reportError,
  });
  const signIn = useMutation({
    mutationFn: (providerId?: string) =>
      api<{ url: string }>(`${providersPath}/chatgpt/start`, {
        method: "POST",
        body: JSON.stringify({ providerId }),
      }),
    onMutate: () => setFeedback(undefined),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: reportError,
  });
  const busy = [save, add, disconnect, signIn].some((mutation) => mutation.isPending);

  return (
    <Card id="providers">
      <CardHeader>
        <CardTitle>Providers</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {query.isPending && <p role="status">Loading providers…</p>}
        {query.isError && (
          <p role="alert">
            Could not load providers.{" "}
            <button type="button" className="underline" onClick={() => void query.refetch()}>
              Retry
            </button>
          </p>
        )}
        {selected && (
          <div className="space-y-3">
            <div className="grid gap-1.5">
              <label htmlFor="default-provider" className="font-medium">
                Default provider
              </label>
              <NativeSelect
                id="default-provider"
                className="w-full"
                value={selected.id}
                disabled={busy}
                onChange={(event) => {
                  setDraft({ id: event.target.value });
                  setFeedback(undefined);
                }}
              >
                {providers.map((provider) => (
                  <NativeSelectOption key={provider.id} value={provider.id}>
                    {providerLabel(provider)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <p className="text-muted-foreground">
                Used for new sessions. You can choose a different provider when starting a task.
              </p>
            </div>
            {chatgpt ? (
              <div className="grid gap-1.5">
                <label htmlFor="chatgpt-model" className="font-medium">
                  ChatGPT model
                </label>
                <NativeSelect
                  id="chatgpt-model"
                  className="w-full"
                  value={model ?? ""}
                  disabled={busy || !models.length}
                  onChange={(event) => setDraft({ id: selected.id, model: event.target.value })}
                >
                  {!models.length && (
                    <NativeSelectOption value="">
                      {modelQuery.isPending ? "Loading models…" : "No models available"}
                    </NativeSelectOption>
                  )}
                  {models.map((item) => (
                    <NativeSelectOption key={item.id} value={item.id}>
                      {item.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {modelQuery.isError && (
                  <p role="alert">
                    {modelQuery.error.message}{" "}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => void modelQuery.refetch()}
                    >
                      Retry
                    </button>
                  </p>
                )}
                <a
                  className="w-fit underline"
                  href="https://chatgpt.com/settings/usage"
                  target="_blank"
                  rel="noreferrer"
                >
                  Manage ChatGPT usage
                </a>
              </div>
            ) : (
              <p className="break-words text-muted-foreground">
                {selected.available
                  ? `Model ${selected.model}`
                  : "The shared free provider is unavailable."}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy || (chatgpt ? !model : !selected.available)}
                onClick={() => save.mutate(selected.id)}
              >
                Save default
              </Button>
              {chatgpt && query.data?.chatgptEnabled && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => signIn.mutate(selected.id)}
                >
                  Reconnect ChatGPT
                </Button>
              )}
              {(selected.kind === "compatible" || chatgpt) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Remove ${providerLabel(selected)}?`,
                        description: "Sessions using this connection will lose access to it.",
                        confirmLabel: "Remove provider",
                        destructive: true,
                      })
                    ) {
                      disconnect.mutate(selected.id);
                    }
                  }}
                >
                  Remove provider
                </Button>
              )}
            </div>
          </div>
        )}
        {query.data && (
          <div className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !query.data.chatgptEnabled}
                onClick={() => signIn.mutate(undefined)}
              >
                Continue with ChatGPT
              </Button>
              {!form && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setFeedback(undefined);
                    setForm(emptyForm);
                  }}
                >
                  Add OpenAI-compatible provider
                </Button>
              )}
            </div>
            <p className="text-muted-foreground">
              {query.data.chatgptEnabled
                ? "Use an eligible ChatGPT plan with your connected account."
                : "ChatGPT sign-in is unavailable on this server."}
            </p>
            {form && (
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  add.mutate(form);
                }}
              >
                {(
                  [
                    { key: "name", label: "Provider name", max: 80 },
                    {
                      key: "baseUrl",
                      label: "API base URL",
                      max: 2000,
                      type: "url",
                      placeholder: "https://api.example.com/v1",
                    },
                    { key: "model", label: "Model ID", max: 200 },
                    { key: "apiKey", label: "API key (optional)", max: 4096, type: "password" },
                  ] as const
                ).map((field) => (
                  <div key={field.key} className="grid gap-1.5">
                    <label htmlFor={`provider-${field.key}`} className="font-medium">
                      {field.label}
                    </label>
                    <Input
                      id={`provider-${field.key}`}
                      value={form[field.key]}
                      disabled={busy}
                      type={"type" in field ? field.type : "text"}
                      placeholder={"placeholder" in field ? field.placeholder : undefined}
                      required={field.key !== "apiKey"}
                      maxLength={field.max}
                      autoComplete="off"
                      onChange={(event) => setForm({ ...form, [field.key]: event.target.value })}
                    />
                  </div>
                ))}
                <div className="flex gap-2">
                  <Button size="sm" type="submit" disabled={busy}>
                    Add provider
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => setForm(undefined)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
        {feedback && (
          <p
            role={feedback.error ? "alert" : "status"}
            className={feedback.error ? "text-destructive" : undefined}
          >
            {feedback.text}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
