/**
 * Production build for a single cloud app.
 *
 * Two consumer shapes:
 *
 *   Monorepo (this repo):
 *     NODE_ENV=production APP_ID=<id> bun run packages/cloud/scripts/build.ts
 *     # appDir defaults to apps/cloud/services/<APP_ID>, run from workspace root.
 *
 *   Standalone (npm consumer, see cloud-template):
 *     NODE_ENV=production APP_ID=<id> APP_DIR=. bun run node_modules/@k2b/cloud/scripts/build.ts
 *     # appDir = APP_DIR (resolved against cwd) and must be the directory
 *     # that CONTAINS src/, since entrypoints resolve to <appDir>/src/*.
 *
 * Output goes to <cwd>/dist:
 *   server.js            bundled Bun entry
 *   _ssr/<island>.js     hydration bundles (auto-emitted by the SSR plugin)
 *   public/<id>/app.css  Tailwind, if the app has src/styles/app.css
 *   public/<id>/...      anything from <appDir>/public/
 *   assets/...           anything from <appDir>/src/assets/ (appAssetPath)
 *   first-styles.json    which classes each rule of the stylesheets needs, for
 *                        the small styles of a first visit
 *   cli/<name>/...       `cld` plugin per `defineApp({ cli })` module: cli.js,
 *                        references/*.md, manifest.json
 *
 * If the app needs additional artefacts (core's global.css, logo, katex),
 * it ships a `scripts/build-extras.ts` that this script runs at the end.
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, gzip, constants as zlibConstants } from "node:zlib";
import { Glob } from "bun";
import type { AppCliModules } from "../src/contracts/app";
import { writeAppFavicon } from "./app-favicon";
import { buildBrowserPerformance } from "./browser-performance";
import { buildCanvasWorkers, CANVAS_WORKER_DEFINES } from "./build-canvas-workers";
import { dropVendorAnyCopiesIn } from "./css-vendor-any";
import { writeFirstStyles } from "./first-styles";
import { writeInstallableIcons } from "./installable-assets";
import tailwind from "./tailwind";

const appId = process.env.APP_ID;
if (!appId) throw new Error("APP_ID env var required");

// Build output is relative to the consuming project, including npm consumers.
const root = process.cwd();

// Framework dir — works whether this script is in packages/cloud/scripts/
// (monorepo) or node_modules/@k2b/cloud/scripts/ (npm install).
const frameworkDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const release = process.env.CLOUD_RELEASE?.trim() || "local";
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(release)) {
  throw new Error(`Invalid CLOUD_RELEASE: ${JSON.stringify(release)}`);
}
const version = process.env.CLOUD_VERSION?.trim() || "0.0.0-local";
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`Invalid CLOUD_VERSION: ${JSON.stringify(version)}`);
}
const syncPackagePath = Bun.resolveSync("@k2b/sync/package.json", frameworkDir);
const syncPackage = JSON.parse(await readFile(syncPackagePath, "utf8")) as {
  version?: unknown;
};
if (typeof syncPackage.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(syncPackage.version)) {
  throw new Error("Could not resolve the installed @k2b/sync version");
}
const syncVersion = syncPackage.version;

// App dir — APP_DIR override for standalone consumers, defaults to monorepo
// convention. Resolved against cwd if relative.
const appDir = process.env.APP_DIR ? resolve(root, process.env.APP_DIR) : resolve(root, "apps/cloud/services", appId);
if (!existsSync(appDir)) throw new Error(`Unknown app dir: ${appDir} (set APP_DIR or check APP_ID)`);
// Share the resolved source directory with defineApp before importing config.
process.env.APP_DIR = appDir;

const dist = resolve(root, "dist");
const distPublic = resolve(dist, "public");
const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

await rm(dist, { recursive: true, force: true });
await mkdir(distPublic, { recursive: true });

const compressibleExtensions = new Set([".css", ".html", ".js", ".json", ".map", ".svg", ".txt", ".xml"]);

async function precompressDistAssets(dir: string): Promise<void> {
  if (!existsSync(dir)) return;

  const files: string[] = [];
  for await (const file of new Glob("**/*").scan({ cwd: dir, absolute: true, onlyFiles: true })) {
    if (file.endsWith(".br") || file.endsWith(".gz")) continue;
    if (compressibleExtensions.has(extname(file))) files.push(file);
  }

  // One file per core. One after the other, Brotli at its best quality took most of a production build.
  const waiting = files.values();
  const compressWaiting = async () => {
    for (const file of waiting) {
      const source = await readFile(file);
      const [br, gz] = await Promise.all([
        compressBrotli(source, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY,
          },
        }),
        compressGzip(source, { level: zlibConstants.Z_BEST_COMPRESSION }),
      ]);

      await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, gz)]);
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, compressWaiting));
}

// Register the app's SSR plugin (Solid JSX transform + island bundler).
// In the monorepo this resolves via `apps/cloud/services/<id>/src/config`; in standalone
// it resolves via the appDir path (because the script's relative imports
// only work for monorepo, we use absolute file:// for standalone).
const configPath = resolve(appDir, "src/config");
const { app, plugin } = await import(configPath);

// 1. Server entry — also emits dist/_ssr/<island>.js via the SSR plugin.
// @peculiar/x509 uses tsyringe, whose decorators require this polyfill before
// any app dependency is evaluated. A wrapper keeps that ordering identical for
// every production app without requiring app-owned bootstrap imports.
const serverEntry = resolve(dist, ".server-entry.ts");
const reflectMetadata = Bun.resolveSync("reflect-metadata", frameworkDir);
const platformStart = resolve(frameworkDir, "src/start.ts");
const declaredAppId = app?.meta.id ?? appId;
if (declaredAppId !== appId)
  throw new Error(`APP_ID ${JSON.stringify(appId)} does not match declared app ${JSON.stringify(declaredAppId)}`);
await writeFile(
  serverEntry,
  `import ${JSON.stringify(reflectMetadata)};\nimport { startPlatform } from ${JSON.stringify(platformStart)};\nconst application = await startPlatform({ appId: ${JSON.stringify(declaredAppId)}, load: () => import(${JSON.stringify(resolve(appDir, "src/index.ts"))}) });\nexport default application.default;\n`,
);
let server: Awaited<ReturnType<typeof Bun.build>>;
try {
  server = await Bun.build({
    entrypoints: [serverEntry],
    outdir: dist,
    naming: "server.js",
    target: "bun",
    minify: true,
    define: {
      __CLOUD_VERSION__: JSON.stringify(version),
      __CLOUD_RELEASE__: JSON.stringify(release),
      __CLOUD_SYNC_VERSION__: JSON.stringify(syncVersion),
      ...CANVAS_WORKER_DEFINES,
      __CLOUD_APP_ASSETS__: JSON.stringify("./assets/"),
      __CLOUD_CLI_PLUGINS__: JSON.stringify("./cli/"),
    },
    plugins: [(app?.plugin ?? plugin)()],
  });
} finally {
  await rm(serverEntry, { force: true });
}
if (!server.success) {
  for (const m of server.logs) console.error(m);
  throw new Error("Server bundle failed");
}
await buildCanvasWorkers(dist, await Bun.file(resolve(dist, "server.js")).text());

// 2. Per-app Tailwind stylesheet.
const appCss = resolve(appDir, "src/styles/app.css");
if (existsSync(appCss)) {
  const out = resolve(distPublic, appId);
  await mkdir(out, { recursive: true });
  const css = await Bun.build({
    entrypoints: [appCss],
    outdir: out,
    naming: "app.css",
    root,
    plugins: [tailwind],
  });
  if (!css.success) {
    for (const m of css.logs) console.error(m);
    throw new Error("App CSS build failed");
  }
}

// 3. Per-app static assets.
const appPublic = resolve(appDir, "public");
if (existsSync(appPublic)) {
  await cp(appPublic, resolve(distPublic, appId), { recursive: true });
}

// Server-side assets the bundle reads through appAssetPath().
const appAssets = resolve(appDir, "src/assets");
if (existsSync(appAssets)) {
  await cp(appAssets, resolve(dist, "assets"), { recursive: true });
}

// `cld` plugins: one self-contained module bundle plus references per module.
// Imported after the app config so the framework sees the APP_DIR set above.
const { buildCliPlugin, writeCliPlugin } = await import("../src/_internal/cli-plugins");
const cliModules: AppCliModules = app?.meta.cli ?? {};
for (const [name, declaration] of Object.entries(cliModules)) {
  const plugin = await buildCliPlugin({ appDir, appId, name, declaration, version });
  await writeCliPlugin(resolve(dist, "cli", name), plugin);
}

if (app?.meta.installable) await writeInstallableIcons(distPublic, appId, app.meta.installable);

if (appId !== "core" && app) {
  await writeAppFavicon({
    publicDir: distPublic,
    appId,
    icon: app.meta.icon,
  });
}

// 4. Optional app-specific extras (e.g. core's global.css + logo + katex).
const extras = resolve(appDir, "scripts/build-extras.ts");
if (existsSync(extras)) {
  process.env.WORKSPACE_ROOT = root;
  process.env.DIST_DIR = dist;
  await import(extras);
}

// Every stylesheet the app ships, its own and the extras: no vendor copy of an `:is()` rule that never applies.
await dropVendorAnyCopiesIn(distPublic);
// What a first visit gets of them, cut from the finished sheets.
await writeFirstStyles(dist, appId, release);
await buildBrowserPerformance(distPublic, appId);
await precompressDistAssets(resolve(dist, "public"));
await precompressDistAssets(resolve(dist, "_ssr"));

console.log(`Built ${appId} → ${dist}`);
