/** Immutable page styles and optional UI bundle, served below /public/code-kit/. */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishTablerFonts } from "./tabler-assets";

export type CodeKitManifest = { css: string; html: string; elements: string; script: string };

const declarations = (block: string) =>
  [...block.matchAll(/^\s*(--k2-[a-z0-9-]+):\s*([^;]+);/gm)].map((m) => `${m[1]}:${m[2]!.trim()};`).join("");
/** The body of the first rule that starts with `selector {` at the start of a line. */
const ruleBody = (css: string, selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`v2.css has no rule ${selector}`);
  let depth = 0;
  for (let index = css.indexOf("{", start); index < css.length; index++) {
    if (css[index] === "{") depth++;
    else if (css[index] === "}" && --depth === 0) return css.slice(css.indexOf("{", start) + 1, index);
  }
  throw new Error(`v2.css rule ${selector} does not close`);
};

/**
 * The v2 tokens on the frame's root, from v2.css itself so they never drift: the light values, the dark values under
 * `data-theme="dark"` (screen only, as in v2), and the phone's text edge.
 */
export function codeKitTokens(v2: string): string {
  const light = declarations(ruleBody(v2, "\n.k2-ui"));
  const dark = declarations(ruleBody(v2, '  .k2-ui[data-theme="dark"]'));
  const phone = declarations(ruleBody(v2.slice(v2.indexOf("@media not all and (min-width: 1024px)")), "\n  .k2-ui"));
  if (!light.includes("--k2-surface:") || !dark.includes("--k2-surface:") || !phone.includes("--k2-edge:"))
    throw new Error("v2.css changed its token blocks; update codeKitTokens");
  return (
    `:root{color-scheme:light;${light}font:var(--k2-t-row);color:var(--k2-text)}` +
    `@media screen{:root[data-theme="dark"]{color-scheme:dark;${dark}}}` +
    `@media not all and (min-width:1024px){:root{${phone}}}`
  );
}

const hashed = async (directory: string, name: string, text: string) => {
  const file = name.replace(/(\.[a-z]+)$/, `-${createHash("sha256").update(text).digest("hex").slice(0, 12)}$1`);
  await writeFile(resolve(directory, file), text);
  return file;
};
export async function buildCodeKitAssets(publicDir: string): Promise<CodeKitManifest> {
  const directory = resolve(publicDir, "code-kit");
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const ui = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/package.json")));
  const css =
    codeKitTokens(await readFile(resolve(ui, "src/v2/v2.css"), "utf8")) +
    (await readFile(resolve(import.meta.dir, "../src/code/kit.port.css"), "utf8"));
  const asset = (name: string) => readFile(resolve(ui, "dist", name), "utf8");
  const manifest: CodeKitManifest = {
    css: await hashed(directory, "kit.css", css),
    html: await hashed(directory, "html.css", await asset("html.css")),
    elements: await hashed(directory, "elements.css", await publishTablerFonts(publicDir, await asset("elements.css"))),
    script: await hashed(directory, "elements.js", await asset("elements.js")),
  };
  await writeFile(resolve(directory, "manifest.json"), JSON.stringify(manifest));
  return manifest;
}

if (import.meta.main) {
  if (process.argv.includes("--help")) {
    console.log(`usage: bun ${basename(import.meta.path)} <public-dir>\nBuilds the Code page kit into <public-dir>/code-kit.`);
    process.exit(0);
  }
  const target = process.argv[2];
  if (!target) throw new Error("Name the public directory");
  console.log(await buildCodeKitAssets(resolve(target)));
}
