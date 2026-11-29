export type Page<T> = { items: T[]; nextCursor: string | null };

export function pageUrl(endpoint: string, before: string | null) {
  if (!before) return endpoint;
  return `${endpoint}${endpoint.includes("?") ? "&" : "?"}before=${encodeURIComponent(before)}`;
}

export function uniqueItems<T extends { id: string }>(pages: Page<T>[]) {
  const items = new Map<string, T>();
  for (const page of pages) {
    for (const item of page.items) {
      if (!items.has(item.id)) items.set(item.id, item);
    }
  }
  return [...items.values()];
}
