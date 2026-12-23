import type { ReleaseInfo } from "./types";

export const GITHUB_REPO = "sametakbal/kafka-suite";
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases`;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

/** Parses a semantic version string such as "v2.1.0" or "2.1.0-beta.1". */
export function parseVersion(raw: string): ParsedVersion | null {
  const cleaned = raw.trim().replace(/^[vV]/, "").split("+")[0];
  if (!cleaned) return null;
  const dash = cleaned.indexOf("-");
  const core = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
  const pre = dash >= 0 ? cleaned.slice(dash + 1) : "";

  const parts = core.split(".");
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;

  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = parts.length === 3 ? Number(parts[2]) : 0;
  const prerelease = pre ? pre.split(".").filter(Boolean) : [];
  return { major, minor, patch, prerelease };
}

/** Strips a leading "v"/"V" and build metadata for display and storage. */
export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^[vV]/, "").split("+")[0];
}

/** Standard SemVer ordering: negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  // A normal release has higher precedence than a pre-release of the same version.
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) {
      const diff = Number(ia) - Number(ib);
      if (diff !== 0) return diff;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (ia !== ib) {
      return ia < ib ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerVersion(latest: string, current: string): boolean {
  const pl = parseVersion(latest);
  const pc = parseVersion(current);
  if (!pl || !pc) return false;
  return compareVersions(latest, current) > 0;
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  draft?: unknown;
  prerelease?: unknown;
}

/** Fetches the latest published GitHub release for Kafka Suite; throws on network or HTTP errors. */
export async function fetchLatestRelease(
  fetcher: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<ReleaseInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(RELEASES_API_URL, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub API responded with HTTP ${res.status}`);

    const data = (await res.json()) as GitHubReleasePayload;
    if (data.draft === true || data.prerelease === true) return null;

    const tagName = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
    if (!tagName || !parseVersion(tagName)) return null;

    const version = normalizeVersion(tagName);
    const rawUrl = typeof data.html_url === "string" ? data.html_url.trim() : "";
    const url = rawUrl.startsWith(`https://github.com/${GITHUB_REPO}/`) ? rawUrl : RELEASES_PAGE_URL;
    const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : `Kafka Suite v${version}`;
    const body = typeof data.body === "string" ? data.body.trim() : "";
    const publishedAt = typeof data.published_at === "string" && data.published_at.trim() ? data.published_at.trim() : null;

    return { version, tagName, name, body, url, publishedAt };
  } finally {
    clearTimeout(timer);
  }
}
