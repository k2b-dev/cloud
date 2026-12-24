// Preliminary installation check. Run from the application folder.
// Usage: node node_modules/@k2b/ui/skills/k2b-ui/port/check.mjs
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

// find node_modules/@k2b/ui from the current folder upwards, as the app's bundler would
let folder = resolve(process.cwd());
let root;
while (!root) {
  const candidate = join(folder, "node_modules", "@k2b", "ui");
  if (existsSync(join(candidate, "package.json"))) root = candidate;
  else if (dirname(folder) === folder) stop("@k2b/ui is not installed here. Run this in your app's folder after installing @k2b/ui.");
  else folder = dirname(folder);
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const shipped = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
const release = (version) => version.split("+")[0].split("-", 1)[0].split(".").map(Number);
const required = release(shipped.version);
const installed = release(pkg.version);
const difference = installed.map((value, i) => value - required[i]).find((value) => value !== 0);
if (difference < 0 || (difference === undefined && pkg.version.split("+")[0].includes("-") && !shipped.version.includes("-"))) {
  stop(`This skill requires @k2b/ui ${shipped.version} or newer. Found ${pkg.version}.`);
}
for (const path of ["./v2", "./v2/list-query"]) {
  const types = pkg.exports?.[path]?.types;
  if (!types || !existsSync(join(root, types))) stop(`Missing public declarations for @k2b/ui${path.slice(1)}.`);
}
console.log(`Found @k2b/ui ${pkg.version} declarations. Check the public props and typecheck the port. Verify visual parity separately.`);
