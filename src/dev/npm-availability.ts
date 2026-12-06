/** A published version exists for readers only when its metadata and its
 * tarball both answer. npm can accept a publish and serve the tarball minutes
 * later, so a release must wait for the tarball, not for the publish call. */

export type PackageRef = { name: string; version: string };

export type AvailabilityOptions = {
  attempts?: number;
  intervalMs?: number;
  requestTimeoutMs?: number;
  registry?: string;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

// 30 minutes. The 0.6.1 release saw two tarballs take about 10 minutes each.
export const DEFAULT_AVAILABILITY_ATTEMPTS = 180;
export const DEFAULT_AVAILABILITY_INTERVAL_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/** Split `name@version`. A scope starts with `@`, so the last `@` separates. */
export function parsePackageRef(spec: string): PackageRef {
  const at = spec.lastIndexOf("@");
  if (at <= 0 || at === spec.length - 1) {
    throw new Error(`Use name@version, for example ennodia@1.2.3. Received: ${spec}`);
  }
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

export async function publiclyDownloadable(
  ref: PackageRef,
  options: AvailabilityOptions = {},
): Promise<boolean> {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const registry = options.registry ?? DEFAULT_REGISTRY;
  try {
    const metadata = await request(
      `${registry}/${encodeURIComponent(ref.name)}/${ref.version}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!metadata.ok) return false;
    const body = await metadata.json() as { version?: unknown; dist?: { tarball?: unknown } };
    if (body.version !== ref.version || typeof body.dist?.tarball !== "string") return false;
    const tarball = await request(body.dist.tarball, {
      method: "HEAD",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return tarball.ok;
  } catch {
    // A network error or a registry hiccup is the same as not served yet.
    return false;
  }
}

/** Resolve when every package is downloadable. Reject after the last attempt
 * with the names that are still missing and what to do next. */
export async function waitForPublicPackages(
  packages: PackageRef[],
  options: AvailabilityOptions = {},
): Promise<void> {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_AVAILABILITY_ATTEMPTS);
  const intervalMs = options.intervalMs ?? DEFAULT_AVAILABILITY_INTERVAL_MS;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((line) => console.log(line));

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const served = await Promise.all(packages.map((ref) => publiclyDownloadable(ref, options)));
    const missing = packages.filter((_, index) => !served[index]).map((ref) => `${ref.name}@${ref.version}`);
    if (missing.length === 0) {
      log(`All ${packages.length} package(s) are publicly downloadable.`);
      return;
    }
    if (attempt === attempts) {
      const windowMs = attempts * intervalMs;
      const window = windowMs >= 60_000
        ? `${Math.round(windowMs / 60_000)} minute(s)`
        : `${Math.round(windowMs / 1_000)} second(s)`;
      throw new Error(
        `npm did not serve ${missing.join(", ")} within ${window}. ` +
          "Published versions are kept. Re-run the failed job when each tarball answers 200.",
      );
    }
    log(
      `Waiting for npm: ${packages.length - missing.length}/${packages.length} downloadable ` +
        `(${attempt}/${attempts}). Missing: ${missing.join(", ")}`,
    );
    await sleep(intervalMs);
  }
}
