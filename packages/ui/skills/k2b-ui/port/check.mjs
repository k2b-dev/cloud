// Before the port: does the @k2b/ui installed in this app have every v2 part the port step and the recipes use?
// Usage (in the app's folder): node <skill>/port/check.mjs
// Exit 0: ready to port. Exit 1: the installed version lacks parts; the message names them. The mockup phase needs
// none of them (only v2.css and the fonts), so keep working on the mockup until the app can upgrade.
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
if (!types) stop(`@k2b/ui ${pkg.version} has no @k2b/ui/v2 entry. The port needs a release after 0.66.0.`);

// every declaration file of v2, read as text: the names the port step uses must be exported there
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

if (missing.length)
  stop(
    `Not ready to port: @k2b/ui ${pkg.version} lacks ${missing.join(", ")}.\n` +
      "The port step and the skill's recipes need the first @k2b/ui release after 0.66.0 that has them.\n" +
      "The mockup phase works with this version: keep building and reviewing the mockup, and port once the app can upgrade.",
  );
console.log(`Ready to port: @k2b/ui ${pkg.version} has every v2 part the port step and the recipes use.`);
