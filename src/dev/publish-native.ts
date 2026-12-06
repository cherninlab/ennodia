import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NATIVE_TARGETS, nativeOutput, nativePackageName, root } from "./native";
import { waitForPublicPackages } from "./npm-availability";

const { values } = parseArgs({ args: process.argv.slice(2), options: { "dry-run": { type: "boolean", default: false }, tag: { type: "string", default: "next" } }, strict: true });
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

async function run(args: string[]): Promise<void> {
  const child = Bun.spawn(args, { stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0) throw new Error(`Native publication command failed: ${args[0]} ${args[1]}`);
}

for (const { id } of NATIVE_TARGETS) {
  const name = nativePackageName(id);
  const archive = join(nativeOutput, `cherninlab-ennodia-${id}-${version}.tgz`);
  if (values["dry-run"]) {
    await run(["npm", "publish", archive, "--dry-run", "--tag", values.tag!]);
    continue;
  }
  const exists = Bun.spawn(["npm", "view", `${name}@${version}`, "version", "--prefer-online"], { stdout: "ignore", stderr: "ignore" });
  if (await exists.exited === 0) await run(["npm", "dist-tag", "add", `${name}@${version}`, values.tag!]);
  else await run(["npm", "publish", archive, "--provenance", "--tag", values.tag!]);
}

// Core's optional dependencies must be downloadable before core is published.
if (!values["dry-run"]) {
  await waitForPublicPackages(NATIVE_TARGETS.map(({ id }) => ({ name: nativePackageName(id), version })));
}
