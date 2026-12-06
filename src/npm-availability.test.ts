import { describe, expect, it } from "bun:test";
import {
  DEFAULT_AVAILABILITY_ATTEMPTS,
  DEFAULT_AVAILABILITY_INTERVAL_MS,
  parsePackageRef,
  publiclyDownloadable,
  waitForPublicPackages,
} from "./dev/npm-availability";

type Registry = Record<string, { metadata?: number; version?: string; tarball?: number }>;

/** A registry that answers per package: metadata status, then tarball status. */
function fakeRegistry(state: Registry) {
  const calls: string[] = [];
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push(`${init?.method ?? "GET"} ${input}`);
    const tarball = /^https:\/\/tarballs\.test\/(.+)\.tgz$/.exec(input);
    if (tarball) return new Response(null, { status: state[decodeURIComponent(tarball[1]!)]?.tarball ?? 404 });
    const metadata = /^https:\/\/registry\.test\/([^/]+)\/([^/]+)$/.exec(input);
    if (!metadata) return new Response(null, { status: 400 });
    const name = decodeURIComponent(metadata[1]!);
    const entry = state[name];
    if (!entry || (entry.metadata ?? 200) !== 200) return new Response(null, { status: entry?.metadata ?? 404 });
    return Response.json({
      version: entry.version ?? metadata[2],
      dist: { tarball: `https://tarballs.test/${encodeURIComponent(name)}.tgz` },
    });
  };
  return { fetch, calls };
}

const options = (registry: ReturnType<typeof fakeRegistry>, extra = {}) => ({
  registry: "https://registry.test",
  fetch: registry.fetch,
  sleep: async () => {},
  log: () => {},
  ...extra,
});

describe("npm availability", () => {
  it("splits scoped and plain package references at the version", () => {
    expect(parsePackageRef("ennodia@0.6.1")).toEqual({ name: "ennodia", version: "0.6.1" });
    expect(parsePackageRef("@cherninlab/ennodia-io@0.6.1-rc.1")).toEqual({ name: "@cherninlab/ennodia-io", version: "0.6.1-rc.1" });
    expect(() => parsePackageRef("ennodia")).toThrow("Use name@version");
    expect(() => parsePackageRef("@cherninlab/ennodia-io")).toThrow("Use name@version");
    expect(() => parsePackageRef("ennodia@")).toThrow("Use name@version");
  });

  it("requires the tarball, not only the metadata", async () => {
    const registry = fakeRegistry({ ennodia: { tarball: 404 } });
    const ref = { name: "ennodia", version: "0.6.1" };

    expect(await publiclyDownloadable(ref, options(registry))).toBe(false);
    expect(registry.calls).toEqual([
      "GET https://registry.test/ennodia/0.6.1",
      "HEAD https://tarballs.test/ennodia.tgz",
    ]);
  });

  it("treats missing metadata, another version and network errors as not served", async () => {
    const ref = { name: "@cherninlab/ennodia-darwin-x64", version: "0.6.1" };

    expect(await publiclyDownloadable(ref, options(fakeRegistry({})))).toBe(false);
    expect(await publiclyDownloadable(ref, options(fakeRegistry({ [ref.name]: { version: "0.6.0", tarball: 200 } })))).toBe(false);
    expect(await publiclyDownloadable(ref, { ...options(fakeRegistry({})), fetch: async () => { throw new Error("offline"); } })).toBe(false);
    expect(await publiclyDownloadable(ref, options(fakeRegistry({ [ref.name]: { tarball: 200 } })))).toBe(true);
  });

  it("waits until a late tarball is served and names what is missing", async () => {
    const state: Registry = {
      ennodia: { tarball: 404 },
      "@cherninlab/ennodia-io": { tarball: 200 },
    };
    const registry = fakeRegistry(state);
    const lines: string[] = [];
    let sleeps = 0;

    await waitForPublicPackages(
      [{ name: "ennodia", version: "0.6.1" }, { name: "@cherninlab/ennodia-io", version: "0.6.1" }],
      options(registry, {
        attempts: 10,
        intervalMs: 10_000,
        log: (line: string) => lines.push(line),
        sleep: async (ms: number) => {
          expect(ms).toBe(10_000);
          sleeps += 1;
          // The core tarball appears after the third wait.
          if (sleeps === 3) state.ennodia!.tarball = 200;
        },
      }),
    );

    expect(sleeps).toBe(3);
    expect(lines).toEqual([
      "Waiting for npm: 1/2 downloadable (1/10). Missing: ennodia@0.6.1",
      "Waiting for npm: 1/2 downloadable (2/10). Missing: ennodia@0.6.1",
      "Waiting for npm: 1/2 downloadable (3/10). Missing: ennodia@0.6.1",
      "All 2 package(s) are publicly downloadable.",
    ]);
  });

  it("fails after the last attempt with the missing packages and the next step", async () => {
    const registry = fakeRegistry({ ennodia: { tarball: 200 }, "@cherninlab/ennodia-darwin-x64": { tarball: 404 } });
    let sleeps = 0;

    await expect(waitForPublicPackages(
      [{ name: "ennodia", version: "0.6.1" }, { name: "@cherninlab/ennodia-darwin-x64", version: "0.6.1" }],
      options(registry, { attempts: 3, intervalMs: 60_000, sleep: async () => { sleeps += 1; } }),
    )).rejects.toThrow(
      "npm did not serve @cherninlab/ennodia-darwin-x64@0.6.1 within 3 minute(s). Published versions are kept. Re-run the failed job when each tarball answers 200.",
    );
    // No sleep after the last attempt.
    expect(sleeps).toBe(2);
  });

  it("waits 30 minutes by default, longer than the slowest tarball seen so far", () => {
    expect((DEFAULT_AVAILABILITY_ATTEMPTS * DEFAULT_AVAILABILITY_INTERVAL_MS) / 60_000).toBe(30);
  });
});
