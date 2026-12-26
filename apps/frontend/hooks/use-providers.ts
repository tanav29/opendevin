import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type Provider = {
  id: string;
  kind: "free" | "legacy" | "chatgpt" | "compatible";
  name: string;
  model: string;
  baseUrl: string | null;
  email: string | null;
  available: boolean;
};

export type ProviderSettings = {
  providers: Provider[];
  defaultProviderId: string;
  chatgptEnabled: boolean;
};

export const providersPath = "/api/settings/providers";
export const providersKey = (userId: string) => ["providers", userId] as const;

export function providerLabel(provider: Provider) {
  return provider.email ? `${provider.name} (${provider.email})` : provider.name;
}

export function useProviders(userId: string) {
  return useQuery({
    queryKey: providersKey(userId),
    queryFn: ({ signal }) => api<ProviderSettings>(providersPath, { signal }),
    enabled: Boolean(userId),
    retry: false,
  });
}
