import { prisma } from "../db/prisma.ts";

const GITHUB_API = "https://api.github.com";

export async function githubRequest(
  path: string,
  token: string | null,
  init?: Omit<RequestInit, "signal">,
) {
  const url = new URL(path, GITHUB_API);
  if (url.origin !== GITHUB_API) throw new Error("Unexpected GitHub API origin");
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/vnd.github+json");
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  headers.set("User-Agent", "opendevin");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(url.href, { ...init, headers, signal: AbortSignal.timeout(10_000) });
}

export function githubRepoPath({ owner, name }: { owner: string; name: string }): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

export async function githubTokenForUser(userId: string): Promise<string | null> {
  const account = await prisma.account.findFirst({
    where: { userId, providerId: "github" },
    select: { accessToken: true },
  });
  return account?.accessToken || null;
}

export async function listBranchPullRequests(
  repo: { owner: string; name: string },
  branch: string,
  token: string,
) {
  let next = `${githubRepoPath(repo)}/pulls?state=all&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&per_page=100`;
  const pulls: {
    number: number;
    title: string;
    url: string;
    state: string;
    author: string | null;
    createdAt: string | null;
    additions: number | null;
    deletions: number | null;
  }[] = [];
  while (next) {
    const response = await githubRequest(next, token);
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
    const page = (await response.json()) as {
      number: number;
      title: string;
      html_url: string;
      merged_at: string | null;
      state: string;
      user: { login: string } | null;
      created_at: string;
    }[];
    pulls.push(
      ...page.map((pr) => ({
        number: pr.number,
        title: pr.title,
        url: pr.html_url,
        state: pr.merged_at ? "merged" : pr.state,
        author: pr.user?.login ?? null,
        createdAt: pr.created_at ?? null,
        additions: null,
        deletions: null,
      })),
    );
    next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] || "";
  }
  await Promise.all(
    pulls
      .filter((pr) => pr.state === "open")
      .map(async (pr) => {
        try {
          const response = await githubRequest(`${githubRepoPath(repo)}/pulls/${pr.number}`, token);
          if (!response.ok) return;
          const detail = (await response.json()) as { additions?: number; deletions?: number };
          pr.additions = detail.additions ?? null;
          pr.deletions = detail.deletions ?? null;
        } catch {
          /* Keep the pull request visible if details are unavailable. */
        }
      }),
  );
  return pulls;
}

// Resolve the GitHub user behind an OAuth token so git commits are authored
// as the user, not a synthetic identity. Falls back to null (caller uses
// session profile) when the API is unreachable or the token is stale.
export async function githubIdentityForToken(
  token: string,
): Promise<{ name: string | null; email: string | null; login: string | null } | null> {
  try {
    const res = await githubRequest("/user", token);
    if (!res.ok) return null;
    const user = (await res.json()) as {
      login?: string;
      name?: string | null;
      email?: string | null;
      id?: number;
    };
    const login = user.login || null;
    let email = user.email || null;
    if (!email) {
      try {
        const emailsRes = await githubRequest("/user/emails", token);
        if (emailsRes.ok) {
          const emails = (await emailsRes.json()) as Array<{
            email?: string;
            primary?: boolean;
            verified?: boolean;
          }>;
          email =
            emails.find((e) => e.primary && e.verified)?.email ||
            emails.find((e) => e.verified)?.email ||
            emails[0]?.email ||
            null;
        }
      } catch {
        // Keep profile email (possibly null) — caller falls back to noreply.
      }
    }
    if (!email && login) {
      email =
        typeof user.id === "number"
          ? `${user.id}+${login}@users.noreply.github.com`
          : `${login}@users.noreply.github.com`;
    }
    return { name: user.name || login, email, login };
  } catch {
    return null;
  }
}

export type GitHubRepoEntry = {
  id: number;
  name: string;
  fullName: string;
  htmlUrl: string;
  cloneUrl: string;
  private: boolean;
  description: string;
  language: string | null;
  stars: number;
  fork: boolean;
  updatedAt: string;
  owner: string;
};

export async function listUserRepos(token: string): Promise<GitHubRepoEntry[]> {
  const res = await githubRequest(
    "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member",
    token,
  );
  if (!res.ok) {
    throw Object.assign(new Error(`GitHub error ${res.status}`), { status: res.status });
  }
  const data = (await res.json()) as Array<{
    id: number;
    name: string;
    full_name: string;
    html_url: string;
    clone_url: string;
    private: boolean;
    description: string | null;
    language: string | null;
    stargazers_count: number;
    fork: boolean;
    updated_at: string;
    owner: { login: string };
  }>;
  return data
    .map((r) => ({
      id: r.id,
      name: r.name,
      fullName: r.full_name,
      htmlUrl: r.html_url,
      cloneUrl: r.clone_url || `${r.html_url}.git`,
      private: !!r.private,
      description: r.description || "",
      language: r.language,
      stars: r.stargazers_count ?? 0,
      fork: !!r.fork,
      updatedAt: r.updated_at,
      owner: r.owner?.login || "",
    }))
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 100);
}

export async function fetchGitHubProfile(token: string): Promise<{
  login: string | null;
  avatarUrl: string | null;
  profileUrl: string | null;
} | null> {
  try {
    const res = await githubRequest("/user", token);
    if (!res.ok) return null;
    const d = (await res.json()) as { login?: string; avatar_url?: string; html_url?: string };
    return {
      login: d.login ?? null,
      avatarUrl: d.avatar_url ?? null,
      profileUrl: d.html_url ?? null,
    };
  } catch {
    return null;
  }
}
