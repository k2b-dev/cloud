import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { installPackedConsumer, runPackedConsumerCommand as run } from "../../../scripts/fixtures/packed-consumer-command";
import { v1Leaks } from "./v2-sheet-v1-leaks";

const packageRoot = resolve(import.meta.dir, "..");
const temporaryRoot = mkdtempSync(join(tmpdir(), "k2b-ui-packed-consumer-"));

try {
  const packDir = join(temporaryRoot, "pack");
  const unpackDir = join(temporaryRoot, "unpacked");
  const consumer = join(temporaryRoot, "consumer");
  mkdirSync(packDir, { recursive: true });
  mkdirSync(unpackDir, { recursive: true });
  mkdirSync(join(consumer, "node_modules", "@k2b"), { recursive: true });

  const npm = Bun.which("npm");
  const tar = Bun.which("tar");
  if (!npm || !tar) throw new Error("npm and tar are required for the packed-consumer smoke");

  const packed = JSON.parse(
    await run([npm, "pack", "--ignore-scripts", "--json", "--silent", "--pack-destination", packDir], packageRoot),
  ) as Array<{ filename: string }>;
  const archive = join(packDir, packed[0]?.filename ?? "");
  // The peer @k2b/ssr is the workspace version that releases together with this @k2b/ui.
  const ssrPacked = JSON.parse(
    await run([npm, "pack", "--ignore-scripts", "--json", "--silent", "--pack-destination", packDir], resolve(packageRoot, "../ssr")),
  ) as Array<{ filename: string }>;
  const ssrArchive = join(packDir, ssrPacked[0]?.filename ?? "");
  // The pinned @k2b/stdlib is the workspace version: a stdlib release bumps this pin and releases together with @k2b/ui.
  const stdlibPacked = JSON.parse(
    await run([npm, "pack", "--ignore-scripts", "--json", "--silent", "--pack-destination", packDir], resolve(packageRoot, "../stdlib")),
  ) as Array<{ filename: string }>;
  const stdlibArchive = join(packDir, stdlibPacked[0]?.filename ?? "");
  await run([tar, "-xzf", archive, "-C", unpackDir], packageRoot);

  const extractedPackage = join(unpackDir, "package");
  const forbiddenPackedFiles = [
    "src/index.ts",
    "dist/browser/charts/parity.js",
    "dist/ssr/charts/parity.js",
    "dist/types/charts/parity.d.ts",
    "src/styles/css-contract-test-helpers.ts",
    "dist/types/styles/css-contract-test-helpers.d.ts",
  ];
  for (const file of forbiddenPackedFiles) {
    if (existsSync(join(extractedPackage, file))) {
      throw new Error(`packed @k2b/ui must not contain test-only helper: ${file}`);
    }
  }

  const manifest = await Bun.file(join(extractedPackage, "package.json")).json();
  await Bun.write(
    join(consumer, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      // Optional peers stay out: the package must work without them (Playwright serves only v2/testing).
      dependencies: {
        ...manifest.dependencies,
        ...Object.fromEntries(
          Object.entries(manifest.peerDependencies ?? {}).filter(([name]) => !manifest.peerDependenciesMeta?.[name]?.optional),
        ),
        "@k2b/ssr": ssrArchive,
        "@k2b/stdlib": stdlibArchive,
      },
    }),
  );
  // The consumer lives outside the repository and does not inherit its bunfig.toml.
  // A fresh resolve would otherwise pick versions published minutes ago, whose
  // tarballs the registry may not serve yet.
  const releaseAgePolicy = (await Bun.file(resolve(packageRoot, "../../bunfig.toml")).text()).match(/^minimumReleaseAge\w* = .+$/gm);
  if (!releaseAgePolicy?.some((line) => line.startsWith("minimumReleaseAge ="))) {
    throw new Error("bunfig.toml no longer sets install.minimumReleaseAge");
  }
  await Bun.write(join(consumer, "bunfig.toml"), `[install]\n${releaseAgePolicy.join("\n")}\n`);
  const installedUi = join(consumer, "node_modules", "@k2b", "ui");
  if (existsSync(installedUi)) throw new Error("PACKED_CONSUMER_ARTIFACT_STAGED_EARLY: stage @k2b/ui only after install retries finish");
  await installPackedConsumer({
    cmd: [process.execPath, "install", "--ignore-scripts", "--registry=https://registry.npmjs.org"],
    cwd: consumer,
    env: process.env,
    label: "Install packed @k2b/ui consumer",
  });

  // The explicit archive overrides peer resolution. Check the published contract against the actual install.
  const ssrPeer = manifest.peerDependencies?.["@k2b/ssr"];
  const ssr = await Bun.file(join(consumer, "node_modules", "@k2b", "ssr", "package.json")).json();
  if (typeof ssrPeer !== "string" || !Bun.semver.satisfies(ssr.version, ssrPeer)) {
    throw new Error(`Packed @k2b/ui declares @k2b/ssr peer ${ssrPeer}, installed ${ssr.version}`);
  }

  // Install retries may remove node_modules; keep the extracted artifact outside it until they finish.
  mkdirSync(join(consumer, "node_modules", "@k2b"), { recursive: true });
  renameSync(extractedPackage, installedUi);
  if (lstatSync(installedUi).isSymbolicLink()) {
    throw new Error("packed @k2b/ui must be a physical extracted package, not a workspace symlink");
  }
  if (!realpathSync(installedUi).startsWith(realpathSync(temporaryRoot))) {
    throw new Error("packed @k2b/ui resolved outside the isolated consumer");
  }

  for (const file of [
    "LICENSE",
    "map-glyphs/OFL.txt",
    "dist/licenses/ibm-plex-sans.txt",
    "dist/licenses/ibm-plex-mono.txt",
    "dist/licenses/onest.txt",
    "dist/licenses/geist-mono.txt",
    "dist/licenses/tabler-icons.txt",
    "dist/licenses/emojibase-data.txt",
    "dist/licenses/pdfjs-dist.txt",
    "dist/licenses/pdfjs-dist-LICENSE_OPENJPEG.txt",
    "dist/licenses/pdfjs-dist-LICENSE_PDFJS_OPENJPEG.txt",
    "dist/licenses/pdfjs-dist-LICENSE_JBIG2.txt",
    "dist/licenses/pdfjs-dist-LICENSE_PDFJS_JBIG2.txt",
  ]) {
    if (!(await Bun.file(join(installedUi, file)).text()).trim()) throw new Error(`missing packed license: ${file}`);
  }
  // The k2b-ui skill ships in the same version as the primitives it describes, with its recipes and pictures.
  for (const file of [
    "skills/k2b-ui/SKILL.md",
    "skills/k2b-ui/references/recipes.md",
    "skills/k2b-ui/recipes/mail.tsx",
    "skills/k2b-ui/images/mail-1440.png",
  ]) {
    if (!existsSync(join(installedUi, file))) throw new Error(`packed @k2b/ui misses its skill file: ${file}`);
  }
  for (const asset of ["IBM Plex Sans Medium/0-255.pbf", "OFL.txt"]) {
    const resolved = import.meta.resolve(`@k2b/ui/map-glyphs/${asset}`, join(consumer, "index.ts"));
    const path = realpathSync(resolved.startsWith("file:") ? new URL(resolved) : resolved);
    const within = relative(realpathSync(installedUi), path);
    const stat = lstatSync(path);
    if (within.startsWith("..") || isAbsolute(within) || !stat.isFile() || stat.size === 0) {
      throw new Error(`glyph asset did not resolve inside the packed package: ${asset}`);
    }
  }

  const serverSmoke = `
    const resolved = import.meta.resolve("@k2b/ui");
    if (!resolved.includes("/node_modules/@k2b/ui/dist/ssr/index.js")) {
      throw new Error("public root did not resolve to packed dist/ssr/index.js: " + resolved);
    }
    const ui = await import("@k2b/ui");
    const required = ["Button", "Chart", "DatePicker", "Panes", "createPanesLayout", "prompts", "ReactionBar", "reactionPeople", "RichSelect", "RichSelectFacts"];
    const missing = required.filter((name) => ui[name] === undefined);
    if (missing.length) throw new Error("missing representative exports: " + missing.join(", "));
    const { mapStyle, mapPalette, mapAttribution } = ui;
    const style = mapStyle({
      theme: "light", locale: "de",
      tiles: "/_geo/tiles/{z}/{x}/{y}.pbf",
      glyphs: "/_geo/glyphs/{fontstack}/{range}.pbf",
    });
    if (style.version !== 8 || style.layers[0]?.paint?.["background-color"] !== mapPalette.light.land || mapAttribution.length !== 3) {
      throw new Error("packed map exports did not build a style");
    }
    const { renderToString } = await import("solid-js/web");
    const html = renderToString(() => ui.Button({ children: "Packed button" }));
    if (!html.includes("Packed button")) throw new Error("packed SSR component did not render");
    const picker = renderToString(() => ui.RichSelect({
      label: "Destination", value: "review", items: [{ value: "review", label: "Review" }],
    }));
    const trigger = picker.match(new RegExp('<button[^>]*role="combobox"[^>]*>(.*?)</button>', "s"))?.[1];
    if (!trigger?.includes("Review")) {
      throw new Error("packed RichSelect did not render its selected value and control");
    }
  `;
  for (const nodeEnv of ["development", "production"]) {
    await run([process.execPath, "--no-install", "-e", serverSmoke], consumer, { ...process.env, NODE_ENV: nodeEnv });
  }

  const browserSmoke = `
    const resolved = import.meta.resolve("@k2b/ui");
    if (!resolved.includes("/node_modules/@k2b/ui/dist/browser/index.js")) {
      throw new Error("browser root did not resolve to packed dist/browser/index.js: " + resolved);
    }
  `;
  await run([process.execPath, "--no-install", "--conditions=browser", "-e", browserSmoke], consumer);

  // The on-demand field entry resolves inside the packed package in both modes and renders its labelled field on the server.
  const fieldSmoke = `
    const resolved = import.meta.resolve("@k2b/ui/chat-decision-field");
    const mode = process.env.FIELD_BROWSER ? "browser" : "ssr";
    if (!resolved.includes("/node_modules/@k2b/ui/dist/" + mode + "/chat-decision-field.js")) {
      throw new Error("chat decision field did not resolve to packed dist/" + mode + "/chat-decision-field.js: " + resolved);
    }
    if (mode === "ssr") {
      const { ChatDecisionField } = await import("@k2b/ui/chat-decision-field");
      const { renderToString } = await import("solid-js/web");
      const html = renderToString(() => ChatDecisionField({
        label: "Packed value", value: "", onValueChange: () => {}, lines: { safe: { text: "Packed line" } }, current: "safe",
        confirm: { label: "Save" }, decline: { label: "Decline" },
      }));
      if (!html.includes('aria-label="Packed value"') || !html.includes("Packed line")) {
        throw new Error("packed ChatDecisionField did not render its field and line on the server");
      }
    }
  `;
  await run([process.execPath, "--no-install", "-e", fieldSmoke], consumer);
  await run([process.execPath, "--no-install", "--conditions=browser", "-e", fieldSmoke], consumer, { ...process.env, FIELD_BROWSER: "1" });

  const inspectionSmoke = `
    const resolved = import.meta.resolve("@k2b/ui/chart-inspection");
    if (!resolved.includes("/node_modules/@k2b/ui/dist/browser/chart-inspection.js")) {
      throw new Error("chart inspection did not resolve to packed dist/browser/chart-inspection.js: " + resolved);
    }
  `;
  await run([process.execPath, "--no-install", "-e", inspectionSmoke], consumer);
  const chartsSmoke = `
    const { renderBarChartSvg } = await import("@k2b/ui/charts");
    if (!renderBarChartSvg({ data: [{ label: "A", value: 1 }], width: 480, height: 280 }).includes('data-bar-layout="columns"')) {
      throw new Error("packed @k2b/ui/charts did not draw a bar chart");
    }
  `;
  await run([process.execPath, "--no-install", "-e", chartsSmoke], consumer);
  // Browser conditions also run in DOM-free script/sandbox consumers.
  await run([process.execPath, "--no-install", "--conditions=browser", "-e", chartsSmoke], consumer);
  await run([process.execPath, "--no-install", "--conditions=browser", "-e", inspectionSmoke], consumer);

  const chartCoreSmoke = `
    const resolved = import.meta.resolve("@k2b/ui/charts/core");
    const mode = process.env.CHART_CORE_BROWSER ? "browser" : "ssr";
    if (!resolved.includes("/node_modules/@k2b/ui/dist/" + mode + "/charts/core/index.js")) {
      throw new Error("chart core did not resolve inside the packed package: " + resolved);
    }
    const core = await import("@k2b/ui/charts/core");
    if (!core.chartDatumRoles.includes("interval") || "chartRenderers" in core || "chartKinds" in core) {
      throw new Error("packed chart core has the wrong portable runtime exports");
    }
    if (!core.chartSvgWithUiPalette(core.charts.pie({ data: [{ label: "A", value: 1 }] })).includes("--stdlib-chart-c4: #8b5cf6;")) {
      throw new Error("packed chart core did not apply the portable UI palette");
    }
  `;
  await run([process.execPath, "--no-install", "-e", chartCoreSmoke], consumer);
  await run([process.execPath, "--no-install", "--conditions=browser", "-e", chartCoreSmoke], consumer, {
    ...process.env,
    CHART_CORE_BROWSER: "1",
  });

  const inspectionEntry = join(consumer, "inspection-entry.ts");
  await Bun.write(inspectionEntry, 'export { inspectChart } from "@k2b/ui/chart-inspection";\n');
  const inspectionBuild = await Bun.build({
    entrypoints: [inspectionEntry],
    target: "browser",
    format: "esm",
    external: ["solid-js", "solid-js/*"],
    minify: true,
  });
  if (!inspectionBuild.success) {
    throw new Error(`packed chart inspection build failed\n${inspectionBuild.logs.join("\n")}`);
  }
  const inspectionOutput = await inspectionBuild.outputs[0]!.text();
  const inspectionBytes = new TextEncoder().encode(inspectionOutput).byteLength;
  if (inspectionOutput.includes("solid-js")) {
    throw new Error("packed chart inspection build requires Solid");
  }
  // The single-export inspector measures 17,246 bytes with the popover helpers for
  // Safari from 15.4 (#7493). Keep ~2% headroom; catalogues/frameworks stay outside.
  if (inspectionBytes > 17_600) {
    throw new Error(`packed chart inspection browser build is too large: ${inspectionBytes} bytes`);
  }

  const globalStyles = import.meta.resolve("@k2b/ui/global.css", join(consumer, "index.ts"));
  if (!globalStyles.includes("/node_modules/@k2b/ui/dist/global.css")) {
    throw new Error(`global stylesheet did not resolve from packed dist: ${globalStyles}`);
  }
  const cssEntry = join(consumer, "global.css");
  const cssOut = join(consumer, "css-dist");
  await Bun.write(cssEntry, '@import "@k2b/ui/global.css";\n');
  const cssBuild = await Bun.build({ entrypoints: [cssEntry], outdir: cssOut });
  if (!cssBuild.success) {
    throw new Error(`packed global stylesheet build failed\n${cssBuild.logs.join("\n")}`);
  }
  const cssOutput = await Bun.file(join(cssOut, "global.css")).text();
  for (const [label, pattern] of [
    ["UI scope", /\.k2b-ui/],
    ["Onest preset", /Onest/],
    ["Tabler preset", /font-family:\s*tabler-icons/],
  ] as const) {
    if (!pattern.test(cssOutput)) throw new Error(`packed global stylesheet is missing ${label}`);
  }

  // the second font preset, which the global stylesheet does not import
  const onestEntry = join(consumer, "onest.css");
  await Bun.write(onestEntry, '@import "@k2b/ui/fonts/onest.css";\n');
  const onestBuild = await Bun.build({ entrypoints: [onestEntry], outdir: cssOut });
  if (!onestBuild.success) throw new Error(`packed Onest preset build failed\n${onestBuild.logs.join("\n")}`);
  if (!/font-family:\s*"?Geist Mono/.test(await Bun.file(join(cssOut, "onest.css")).text())) {
    throw new Error("packed Onest preset is missing its faces");
  }

  const baseStyles = import.meta.resolve("@k2b/ui/base.css", join(consumer, "index.ts"));
  if (!baseStyles.includes("/node_modules/@k2b/ui/dist/base.css")) {
    throw new Error(`base stylesheet did not resolve from packed dist: ${baseStyles}`);
  }
  if (!(await Bun.file(baseStyles.startsWith("file:") ? new URL(baseStyles) : baseStyles).text()).includes("@layer k2b-base")) {
    throw new Error("packed base stylesheet is missing its k2b-base layer");
  }

  // v2 (provisional): the entry resolves to its own server and browser builds, and its stylesheet bundles on its own.
  // The server build runs here; the browser build wires DOM events when it loads, so it is resolved and bundled for
  // the browser like the v1 entry below, not run.
  const v2Smoke = `
    const resolved = import.meta.resolve("@k2b/ui/v2");
    const mode = process.env.V2_BROWSER ? "browser" : "ssr";
    if (!resolved.includes("/node_modules/@k2b/ui/dist/" + mode + "/v2/index.js")) {
      throw new Error("v2 entry did not resolve inside the packed package: " + resolved);
    }
    if (!process.env.V2_BROWSER) {
      const elements = await import("@k2b/ui/elements");
      if (typeof elements.registerElements !== "function" || typeof elements.ui.confirm !== "function")
        throw new Error("packed elements entry cannot be imported without a browser");
      const v2 = await import("@k2b/ui/v2");
      if (v2.typeRoles?.row?.size !== 13 || v2.textEdge?.wide !== 20) throw new Error("packed v2 entry has the wrong tokens");
      const { renderToString } = await import("solid-js/web");
      const touch = renderToString(() => v2.Workspace({
        touch: { menu: { label: "Open menu", onClick() {} } },
        get children() {
          return v2.Pane({
            label: "Handover",
            get children() { return v2.SignatureInput({ value: null, onChange() {} }); },
          });
        },
      }));
      if (!touch.includes("data-k2-touch") || !touch.includes("Open menu") || !touch.includes("SignatureInput")) {
        throw new Error("packed touch workspace did not render its menu and signature field on the server");
      }
      if (typeof v2.QrScanner !== "function" || typeof v2.signatureToPng !== "function" || v2.parseSignature("") !== null) {
        throw new Error("packed v2 entry is missing its touch controls or signature helpers");
      }
    }
  `;
  await run([process.execPath, "--no-install", "-e", v2Smoke], consumer);
  await run([process.execPath, "--no-install", "--conditions=browser", "-e", v2Smoke], consumer, { ...process.env, V2_BROWSER: "1" });
  // v2/testing loads without Playwright installed: Playwright is an optional peer and only a type there.
  const v2TestingSmoke = `
    const resolved = import.meta.resolve("@k2b/ui/v2/testing");
    if (!resolved.includes("/node_modules/@k2b/ui/dist/ssr/v2/testing/index.js")) {
      throw new Error("v2/testing did not resolve inside the packed package: " + resolved);
    }
    const testing = await import("@k2b/ui/v2/testing");
    for (const name of ["measureV2Layout", "describeV2Page", "settled"])
      if (typeof testing[name] !== "function") throw new Error("packed v2/testing misses " + name);
  `;
  await run([process.execPath, "--no-install", "-e", v2TestingSmoke], consumer);
  const v2BrowserEntry = join(consumer, "v2-browser-entry.ts");
  await Bun.write(v2BrowserEntry, 'export { typeRoles, Workspace, Row, Table, Lightbox } from "@k2b/ui/v2";\n');
  const v2BrowserBuild = await Bun.build({
    entrypoints: [v2BrowserEntry],
    outdir: join(consumer, "v2-browser-dist"),
    target: "browser",
    format: "esm",
    external: ["solid-js", "solid-js/*"],
  });
  if (!v2BrowserBuild.success) throw new Error(`packed v2 browser build failed\n${v2BrowserBuild.logs.join("\n")}`);
  for (const name of ["engine", "worker", "openjpeg", "jbig2"]) {
    if (!v2BrowserBuild.outputs.some((file) => file.kind === "asset" && basename(file.path).startsWith(`pdf-viewer-${name}-`) && file.size))
      throw new Error(`Missing PDF asset in the packed browser build: ${name}`);
  }
  for (const asset of ["html.css", "elements.css", "elements.js"]) {
    const file = import.meta.resolve(`@k2b/ui/${asset}`, join(consumer, "index.ts"));
    if (!file.endsWith("/node_modules/@k2b/ui/dist/" + asset) || !Bun.file(new URL(file)).size)
      throw new Error("Missing standalone HTML asset: " + asset);
  }
  const v2Styles = import.meta.resolve("@k2b/ui/v2.css", join(consumer, "index.ts"));
  if (!v2Styles.includes("/node_modules/@k2b/ui/dist/v2.css")) {
    throw new Error(`v2 stylesheet did not resolve from packed dist: ${v2Styles}`);
  }
  const v2CssEntry = join(consumer, "v2.css");
  await Bun.write(v2CssEntry, '@import "@k2b/ui/v2.css";\n');
  const v2CssBuild = await Bun.build({ entrypoints: [v2CssEntry], outdir: join(consumer, "v2-css-dist") });
  if (!v2CssBuild.success) {
    throw new Error(`packed v2 stylesheet build failed\n${v2CssBuild.logs.join("\n")}`);
  }
  const v2CssOutput = await Bun.file(join(consumer, "v2-css-dist", "v2.css")).text();
  // v2.css carries the chart's own stylesheet, so a chart renders with v2.css alone; every v1 rule in it hangs on a chart.
  const leaks = v1Leaks(v2CssOutput);
  if (!/\.k2-ui\b/.test(v2CssOutput) || !v2CssOutput.includes("--k2-t-row") || leaks.length > 0) {
    throw new Error(
      `packed v2 stylesheet must carry the .k2-ui scope and its tokens, and of v1 only chart rules; found ${leaks.join(", ")}`,
    );
  }

  const browserEntry = join(consumer, "browser-entry.ts");
  const browserOut = join(consumer, "browser-dist");
  await Bun.write(browserEntry, 'export { Button, DatePicker } from "@k2b/ui";\n');
  const browserBuild = await Bun.build({
    entrypoints: [browserEntry],
    outdir: browserOut,
    target: "browser",
    format: "esm",
    // As in the @k2b/ssr island build: code a component loads on demand, such as the date picker's phone sheet,
    // becomes its own chunk. The budget below counts what a page loads up front: the entry and every chunk it
    // imports statically, but not the chunks behind a dynamic import().
    splitting: true,
    metafile: true,
    external: ["@k2b/ssr", "@k2b/ssr/*", "@k2b/stdlib", "@k2b/stdlib/*", "marked", "solid-js", "solid-js/*"],
  });
  if (!browserBuild.success) {
    throw new Error(`packed browser build failed\n${browserBuild.logs.join("\n")}`);
  }
  const browserOutput = await Bun.file(join(browserOut, "browser-entry.js")).text();
  const staticallyLoaded = new Map<string, string>();
  const loadStatically = async (file: string) => {
    if (staticallyLoaded.has(file)) return;
    const code = await Bun.file(join(browserOut, file)).text();
    staticallyLoaded.set(file, code);
    // `import … from "./x.js"`, `export … from "./x.js"` and `import "./x.js"`; `import("./x.js")` stays deferred.
    for (const match of code.matchAll(/(?:\bfrom\s*|\bimport\s*)["']\.\/([^"']+\.js)["']/g)) await loadStatically(match[1]!);
  };
  await loadStatically("browser-entry.js");
  const upFrontBytes = [...staticallyLoaded.values()].reduce((total, code) => total + code.length, 0);
  const browserChunks = (await Promise.all(browserBuild.outputs.map((output) => output.text()))).join("\n");
  if (browserChunks.includes("react/jsx-runtime")) {
    throw new Error("packed browser build still requires a React JSX transform");
  }
  // Each component family owns its message catalog, so this unminified build
  // carries only the common strings. A leaked family adds several kilobytes.
  // The typed date field with its parser and status line loads up front; its
  // month panel and phone sheet are chunks that load on demand, which keeps
  // the pair at about 87 kB. Do not raise the budget: move code a person needs
  // only after an interaction behind import() of a small local module.
  const upFrontBudget = 104_000;
  if (upFrontBytes > upFrontBudget) {
    const moduleBytes = new Map<string, number>();
    for (const file of staticallyLoaded.keys()) {
      for (const [input, { bytesInOutput }] of Object.entries(browserBuild.metafile?.outputs[`./${file}`]?.inputs ?? {})) {
        const module = input.replace(/^.*\/dist\//, "");
        moduleBytes.set(module, (moduleBytes.get(module) ?? 0) + bytesInOutput);
      }
    }
    const largest = [...moduleBytes].sort((a, b) => b[1] - a[1]).slice(0, 12);
    throw new Error(
      `packed Button + DatePicker browser build loads too much up front: ${upFrontBytes} bytes (budget ${upFrontBudget}). Largest modules:\n${largest.map(([module, bytes]) => `  ${String(bytes).padStart(7)}  ${module}`).join("\n")}`,
    );
  }
  for (const unusedMessage of ["chartCopyFailed", "installCopyLink", "qrCameraPreview", "pdfPreviewHttpError", "composerFormatting"]) {
    if (browserChunks.includes(unusedMessage)) {
      throw new Error(`packed browser build retained unused ${unusedMessage} messages`);
    }
  }
  for (const unusedFamily of ["reconcilePanesLayout", "FileBrowserPanel", "ChatComposer"]) {
    if (browserOutput.includes(unusedFamily)) {
      throw new Error(`packed browser build retained unused ${unusedFamily} code`);
    }
  }

  console.log(
    `Packed @k2b/ui imports and renders via SSR; global CSS bundles; browser tree-shaking produced ${browserOutput.length} bytes; chart inspection ${inspectionBytes} bytes`,
  );
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
