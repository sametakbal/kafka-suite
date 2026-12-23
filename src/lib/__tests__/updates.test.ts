import { describe, expect, it, vi } from "vitest";
import { compareVersions, fetchLatestRelease, isNewerVersion, normalizeVersion, parseVersion, RELEASES_PAGE_URL } from "../updates";

describe("version parsing and comparison", () => {
  it("parses standard and v-prefixed versions", () => {
    expect(parseVersion("v2.1.0")).toEqual({ major: 2, minor: 1, patch: 0, prerelease: [] });
    expect(parseVersion("2.0.1-beta.2+build.9")).toEqual({ major: 2, minor: 0, patch: 1, prerelease: ["beta", "2"] });
    expect(parseVersion("2.1")).toEqual({ major: 2, minor: 1, patch: 0, prerelease: [] });
    expect(parseVersion("not-a-version")).toBeNull();
    expect(normalizeVersion("v2.1.0+abc")).toBe("2.1.0");
  });

  it("compares semver correctly", () => {
    expect(isNewerVersion("v2.0.1", "2.0.0")).toBe(true);
    expect(isNewerVersion("v2.1.0", "2.0.9")).toBe(true);
    expect(isNewerVersion("v2.0.10", "2.0.2")).toBe(true);
    expect(isNewerVersion("v3.0.0", "2.9.9")).toBe(true);
    expect(isNewerVersion("v2.0.0", "2.0.0")).toBe(false);
    expect(isNewerVersion("v1.9.9", "2.0.0")).toBe(false);
    expect(isNewerVersion("v2.0.0", "2.0.1")).toBe(false);
  });

  it("handles pre-release precedence", () => {
    expect(compareVersions("2.1.0", "2.1.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("2.1.0-beta.2", "2.1.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("2.1.0-beta.10", "2.1.0-beta.2")).toBeGreaterThan(0);
    expect(isNewerVersion("2.1.0-rc.1", "2.1.0")).toBe(false);
  });

  it("returns false for invalid versions", () => {
    expect(isNewerVersion("invalid", "2.0.0")).toBe(false);
    expect(isNewerVersion("2.1.0", "invalid")).toBe(false);
  });
});

describe("fetchLatestRelease", () => {
  it("extracts release details from GitHub payload", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v2.1.0",
        name: "Kafka Suite v2.1.0",
        body: "- Added update notifications\n- Bug fixes",
        html_url: "https://github.com/sametakbal/kafka-suite/releases/tag/v2.1.0",
        published_at: "2026-12-23T12:00:00Z",
        draft: false,
        prerelease: false,
      }),
    });

    const rel = await fetchLatestRelease(mockFetch as unknown as typeof fetch);
    expect(rel).toEqual({
      version: "2.1.0",
      tagName: "v2.1.0",
      name: "Kafka Suite v2.1.0",
      body: "- Added update notifications\n- Bug fixes",
      url: "https://github.com/sametakbal/kafka-suite/releases/tag/v2.1.0",
      publishedAt: "2026-12-23T12:00:00Z",
    });
  });

  it("falls back to repo releases URL if html_url is unexpected", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v2.2.0",
        html_url: "https://evil.example/download",
      }),
    });

    const rel = await fetchLatestRelease(mockFetch as unknown as typeof fetch);
    expect(rel?.url).toBe(RELEASES_PAGE_URL);
  });

  it("ignores drafts, prereleases and 404 responses", async () => {
    const draftFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ tag_name: "v2.2.0", draft: true }),
    });
    expect(await fetchLatestRelease(draftFetch as unknown as typeof fetch)).toBeNull();

    const notFoundFetch = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    expect(await fetchLatestRelease(notFoundFetch as unknown as typeof fetch)).toBeNull();
  });

  it("throws on non-404 HTTP errors", async () => {
    const errFetch = vi.fn().mockResolvedValue({ ok: false, status: 403 });
    await expect(fetchLatestRelease(errFetch as unknown as typeof fetch)).rejects.toThrow("HTTP 403");
  });
});
