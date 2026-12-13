// Before the port: is the @k2b/ui installed in this app at least the version the recipes are verified with, and
// do the names of the port step's frame parts appear in its v2 declaration files? A name probe: it proves no
// export and compiles no recipe.
// Usage (in the app's folder): node node_modules/@k2b/ui/skills/k2b-ui/port/check.mjs
// Exit 0: ready to port. Exit 1: the installed version is older or lacks parts; the message names them. The mockup
// phase needs none of them (only v2.css and the fonts), so keep working on the mockup until the app can upgrade.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
const entry = pkg.exports?.["./v2"];
const types = typeof entry === "object" ? entry.types : undefined;
// the earliest version the recipes of this skill are verified with
const minimum = [0, 71, 0];
if (!types) stop(`@k2b/ui ${pkg.version} has no @k2b/ui/v2 entry. The port needs ${minimum.join(".")} or later.`);

// every declaration file of v2, read as text: the names the port step uses must appear there
const read = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return read(path);
    return name.endsWith(".d.ts") ? [readFileSync(path, "utf8")] : [];
  });
const text = read(dirname(join(root, types))).join("\n");
const names = ["Workspace", "Nav", "Pane", "Bar", "Canvas", "Mark", "Menu", "Dialog", "Chip", "Facts", "attachWorkspaces"];
const missing = names.filter((name) => !new RegExp(`\\b${name}\\b`).test(text));
if (!/\bquiet\?: boolean/.test(text)) missing.push("Chip quiet");
if (!/"neutral"/.test(text)) missing.push('state "neutral"');
if (!pkg.exports?.["./v2/list-query"]) missing.push("@k2b/ui/v2/list-query");
// a prerelease ("0.71.0-rc.1") comes before its release, so at the minimum itself it is older
const [core, prerelease] = String(pkg.version).split("+")[0].split(/-(.*)/s);
const installed = core.split(".").map(Number);
const gap = minimum.map((part, at) => (installed[at] ?? 0) - part).find((difference) => difference !== 0) ?? 0;
const older = gap < 0 || (gap === 0 && Boolean(prerelease));

if (missing.length || older)
  stop(
    `Not ready to port: @k2b/ui ${pkg.version}${older ? " is too old" : ` names no ${missing.join(", ")} in its v2 declarations`}.\n` +
      `The port step and the skill's recipes need @k2b/ui ${minimum.join(".")} or later.\n` +
      "The mockup phase works with this version: keep building and reviewing the mockup, and port once the app can upgrade.",
  );
console.log(
  `Ready to port: @k2b/ui ${pkg.version} is at least ${minimum.join(".")}, and its v2 declarations name the frame parts of the port step.`,
);
