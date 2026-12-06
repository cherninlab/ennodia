import { parsePackageRef, waitForPublicPackages } from "./npm-availability";

// Usage: bun run npm:wait ennodia@1.2.3 @cherninlab/ennodia-io@1.2.3
const specs = process.argv.slice(2);
if (specs.length === 0) {
  throw new Error("Use npm:wait name@version [name@version ...].");
}
await waitForPublicPackages(specs.map(parsePackageRef));
