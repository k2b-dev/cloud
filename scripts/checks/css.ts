import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageDir, packageIds } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

const forbiddenSharedStylesheets = new Set(["theme-modern.css", "utilities-detail.css"]);
/** Stylesheets that are their own entry, never imported by global.css: Core's v2.css for v2 pages without the shell. */
const separateSharedEntries = new Set(["v2-page.css"]);
const canonicalSharedStylesheetImports: readonly string[] = [
  // Shared with the v2-only entry (v2-page.css), so a v2 page looks the same under both sheets.
  "v2-app-ink.css",
  "minimal-layout.css",
  "tokens.css",
  "utilities-buttons.css",
  "utilities-layout.css",
  "utilities-navigation.css",
  "utilities-feedback.css",
  "utilities-data.css",
  "utilities-markdown-table.css",
  "utilities-markdown-editor.css",
  "base-popover.css",
  "effects.css",
  "approvals.css",
  "blocks.css",
  "blocks.port.css",
  "blocks-panels.port.css",
  "code-page.css",
  "code-project.port.css",
  "code-project-runs.port.css",
  "feat-code.css",
  "input.css",
  "resource-search.css",
  "search-dialog.port.css",
  "file-chooser.css",
  "profile-picture.css",
  "service-accounts.port.css",
  "panel.css",
  "privacy-screen.css",
];

const withoutCssComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "");

/** Inspect each rule opening, including compact rules and several rules on one line. */
const selectorPreludes = (source: string): string[] =>
  [...source.matchAll(/(?:^|(?<=[{};]))\s*([^{};]+?)\s*\{/g)].map((match) => match[1]!.trim());

const readCssFiles = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((entry) => join(dir, entry))
    .filter((file) => statSync(file).isFile() && file.endsWith(".css"))
    .sort();
};

/** Application JSX must not consume the removed `detail-*` utilities. */
const checkDetailPanelMigration = (workspaceRoot: string, packageNames: string[], report: Report): void => {
  const legacy = /(?:^|[\s"'`])detail-(?:stack|header|section(?:-compact|-label)?|row(?:-icon|-label)?|facts|fact-key)(?=[\s"'`]|$)/;
  for (const name of packageNames) {
    for (const file of listFiles(join(workspaceRoot, packageDir(name), "src"), /\.tsx$/)) {
      if (isTestFile(file)) continue;
      const { sourceFile: source, findings: unparsed } = parseSource(file, readFileSync(file, "utf8"));
      for (const { message } of unparsed) report(file, message);
      const visit = (node: ts.Node) => {
        if (
          ts.isJsxAttribute(node) &&
          node.name.getText(source) === "class" &&
          node.initializer &&
          legacy.test(node.initializer.getText(source))
        ) {
          report(file, `removed detail-* utility at line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
};

type Report = (file: string, message: string) => void;

/** Blanks comments but keeps their newlines, so reported lines stay exact. */
const blankComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g, (comment) => comment.replace(/[^\n]/g, " "));

/**
 * `--ui-focus` is a complete box-shadow, so a color position (border, outline,
 * background, `color-mix`) drops the declaration at computed-value time.
 * Returns the owner of each misuse: the last CSS property, style key,
 * `.style.` assignment, or Tailwind `utility-[` in the same declaration (text
 * after the last `;`, `{`, or `}`). A key colon directly follows its name in
 * formatted code, which keeps a ternary's ` : ` from posing as a key. References
 * without an owner, such as a constant or custom property alias, pass.
 */
const focusShadowMisuses = (source: string): { line: number; owner: string }[] => {
  const code = blankComments(source);
  return [...code.matchAll(/var\(\s*--ui-focus\s*\)/g)].flatMap((match) => {
    const before = code.slice(0, match.index);
    const declaration = before.slice(Math.max(before.lastIndexOf(";"), before.lastIndexOf("{"), before.lastIndexOf("}")) + 1);
    const last = [...declaration.matchAll(/\.style\.(\w+)\s*=|(-{0,2}[A-Za-z][\w-]*)(?:["']?:|-\[)/g)].at(-1);
    const owner = last?.[1] ?? last?.[2];
    if (!owner || owner.startsWith("--") || ["box-shadow", "boxShadow", "shadow"].includes(owner)) return [];
    return [{ line: before.split("\n").length, owner }];
  });
};

/**
 * Bun's CSS bundler rewrites some logical properties for older browsers, such as `inset-inline-start`, and drops their
 * `!important` on the way. The page then looks right in a test that uses the stylesheet as written, and wrong once built.
 * So every `!important` declaration of the repository is bundled alone, and must come out with its `!important`.
 */
const checkImportantSurvivesBundling = async (files: string[], report: (file: string, line: number, message: string) => void) => {
  const found = files.flatMap((file) => {
    const source = blankComments(readFileSync(file, "utf8"));
    return [...source.matchAll(/(?<=[;{}]\s*)[\w-]+\s*:[^;{}]*!important/g)].map((match) => ({
      file,
      line: source.slice(0, match.index).split("\n").length,
      declaration: match[0],
    }));
  });
  const sheet = found.map(({ declaration }, at) => `.i${at}{${declaration}}`).join("\n");
  const built = await Bun.build({ entrypoints: ["/important.css"], files: { "/important.css": sheet }, minify: true });
  const lost = new Set<number>();
  for (const [, selector, body] of (await built.outputs[0]!.text()).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (body!.split(";").every((declaration) => !declaration || declaration.endsWith("!important"))) continue;
    for (const [, at] of selector!.matchAll(/\.i(\d+)/g)) lost.add(Number(at));
  }
  for (const at of lost) {
    const { file, line, declaration } = found[at]!;
    report(file, line, `the bundler drops this !important, so write it without this logical property: ${declaration}`);
  }
};

const checkEmbeddableUiStyles = (packagesRoot: string, report: Report) => {
  const uiStylesheet = join(packagesRoot, "ui", "src", "styles", "index.css");
  const uiFontPresets = ["plex.css", "onest.css"].map((file) => join(packagesRoot, "ui", "src", "fonts", file));
  if (!existsSync(uiStylesheet)) {
    report(uiStylesheet, "missing @k2b/ui stylesheet entrypoint");
    return;
  }

  const source = withoutCssComments(readFileSync(uiStylesheet, "utf8"));
  if (!source.includes('@reference "tailwindcss";')) {
    report(uiStylesheet, "use Tailwind as a compile-time reference without emitting utilities or Preflight");
  }
  if (/@import\s+["']tailwindcss(?:\/preflight\.css)?["']|@layer\s+base\b/.test(source)) {
    report(uiStylesheet, "embeddable UI CSS must not import Tailwind globals or define a base layer");
  }
  if (/(^|[},])\s*(?:html|body|:root)(?=[\s,{])/m.test(source)) {
    report(uiStylesheet, "embeddable UI CSS must not style html, body, or :root");
  }

  for (const prelude of selectorPreludes(source)) {
    if (prelude.startsWith("@") || prelude.split(",").every((part) => /^(?:from|to|\d+(?:\.\d+)?%)$/.test(part.trim()))) continue;
    if (!prelude.includes(".k2b-ui")) report(uiStylesheet, `selector must stay below .k2b-ui: ${prelude}`);
  }

  for (const uiFontPreset of uiFontPresets) {
    if (!existsSync(uiFontPreset)) {
      report(uiFontPreset, "missing optional font preset");
      continue;
    }
    const fontSource = withoutCssComments(readFileSync(uiFontPreset, "utf8"));
    for (const prelude of selectorPreludes(fontSource)) {
      if (prelude.startsWith("@")) continue;
      if (!prelude.includes(".k2b-ui")) report(uiFontPreset, `font preset selector must stay below .k2b-ui: ${prelude}`);
    }
  }
};

export const rule: Rule = {
  name: "css",
  description: "Shared stylesheet cascade, token ownership and focus-ring usage, app style entrypoints, and removed utilities",
  run: async ({ workspaceRoot }) => {
    const packagesRoot = join(workspaceRoot, "packages");
    const sharedStylesRoot = join(packagesRoot, "cloud", "src", "styles");
    const globalStylesheet = join(sharedStylesRoot, "global.css");
    const uiStylesRoot = join(packagesRoot, "ui", "src", "styles");
    const packageNames = packageIds(workspaceRoot);
    const findings: Finding[] = [];
    const report: Report = (file, message) => findings.push({ file, message });

    checkEmbeddableUiStyles(packagesRoot, report);
    checkDetailPanelMigration(workspaceRoot, packageNames, report);
    await checkImportantSurvivesBundling(
      packageNames.flatMap((name) => listFiles(join(workspaceRoot, packageDir(name), "src"), /\.css$/)),
      (file, line, message) => findings.push({ file, line, message }),
    );

    const sharedStylesheets = readCssFiles(sharedStylesRoot);
    const appStylesheets = packageNames
      .map((packageName) => join(workspaceRoot, packageDir(packageName), "src", "styles", "app.css"))
      .filter(existsSync)
      .sort();

    for (const file of sharedStylesheets) {
      const name = relative(sharedStylesRoot, file);
      if (forbiddenSharedStylesheets.has(name)) {
        report(file, "deleted legacy stylesheet must not be reintroduced");
      }
    }

    for (const file of [...sharedStylesheets, ...appStylesheets]) {
      const source = withoutCssComments(readFileSync(file, "utf8"));
      if (source.includes("cloud-soft-ui")) report(file, "legacy cloud-soft-ui selectors are forbidden");
    }

    for (const file of packageNames.flatMap((name) => listFiles(join(workspaceRoot, packageDir(name)), /\.(?:css|js|jsx|ts|tsx)$/))) {
      const raw = readFileSync(file, "utf8");
      if (!isTestFile(file)) {
        for (const { line, owner } of focusShadowMisuses(raw)) {
          findings.push({ file, line, message: `${owner} uses var(--ui-focus), a box-shadow; use it as box-shadow or pick a color token` });
        }
      }
      const source = withoutCssComments(raw);
      const legacyNoticeClass = source.match(/\binfo-block(?:-(?:note|info|success|warning|danger|error))?(?![a-z-])/);
      if (legacyNoticeClass) report(file, `${legacyNoticeClass[0]} must use the shared NoticeCard contract`);
      for (const match of source.matchAll(/var\(\s*(--theme-[A-Za-z0-9_-]+)/g)) {
        report(file, `${match[1]} must use a semantic --ui-* role`);
      }
    }

    const globalSource = readFileSync(globalStylesheet, "utf8");
    const importedSharedStylesheets = [...globalSource.matchAll(/@import\s+["']\.\/(.+?\.css)["'];/g)].map((match) => match[1]!);
    const hasCanonicalImportOrder =
      importedSharedStylesheets.length === canonicalSharedStylesheetImports.length &&
      importedSharedStylesheets.every((stylesheet, index) => stylesheet === canonicalSharedStylesheetImports[index]);
    if (!hasCanonicalImportOrder) {
      report(
        globalStylesheet,
        `shared stylesheet imports must match the canonical cascade order: ${canonicalSharedStylesheetImports.join(", ")} (found: ${importedSharedStylesheets.join(", ")})`,
      );
    }

    for (const file of sharedStylesheets) {
      if (file === globalStylesheet) continue;
      const name = relative(sharedStylesRoot, file);
      if (!forbiddenSharedStylesheets.has(name) && !separateSharedEntries.has(name) && !canonicalSharedStylesheetImports.includes(name)) {
        report(file, "shared stylesheet must be added to the canonical import order");
      }
    }
    for (const name of canonicalSharedStylesheetImports) {
      if (!existsSync(join(sharedStylesRoot, name))) report(globalStylesheet, `canonical import references missing stylesheet ${name}`);
    }

    const utilityOwners = new Map<string, string[]>();
    for (const file of sharedStylesheets) {
      const source = withoutCssComments(readFileSync(file, "utf8"));
      for (const match of source.matchAll(/^@utility\s+([A-Za-z0-9_-]+)/gm)) {
        const name = match[1]!;
        utilityOwners.set(name, [...(utilityOwners.get(name) ?? []), file]);
      }
    }
    for (const [name, owners] of utilityOwners) {
      if (owners.length < 2) continue;
      report(owners[0]!, `@utility ${name} has multiple owners: ${owners.map((file) => relative(workspaceRoot, file)).join(", ")}`);
    }
    const customPropertyOwners = new Map<string, Set<string>>();
    const customPropertyReferences = new Map<string, Set<string>>();
    for (const file of [...sharedStylesheets, ...appStylesheets]) {
      const source = withoutCssComments(readFileSync(file, "utf8"));
      const propertiesDefinedInFile = new Set([...source.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)].map((match) => match[1]!));
      for (const property of propertiesDefinedInFile) {
        customPropertyOwners.set(property, new Set([...(customPropertyOwners.get(property) ?? []), file]));
      }
      for (const match of source.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
        const property = match[1]!;
        customPropertyReferences.set(property, new Set([...(customPropertyReferences.get(property) ?? []), file]));
      }
    }
    // A screen ported from its mockup keeps its CSS in `<screen>.port.css` (beside it or under styles/) and maps its
    // values to the v2 tokens there. Only those readings are collected from it: a v2 token it names must exist, and its
    // own custom properties (a colour the screen sets at runtime) stay the screen's business.
    const portStylesheets = packageNames.flatMap((name) => listFiles(join(workspaceRoot, packageDir(name), "src"), /\.port\.css$/)).sort();
    for (const file of portStylesheets) {
      const source = withoutCssComments(readFileSync(file, "utf8"));
      for (const match of source.matchAll(/var\(\s*(--k2-[A-Za-z0-9_-]+)/g)) {
        const property = match[1]!;
        customPropertyReferences.set(property, new Set([...(customPropertyReferences.get(property) ?? []), file]));
      }
    }

    // Cloud imports the UI package stylesheet. Its defaults are valid owners,
    // while Cloud and application styles may override those theme tokens.
    const declaredIn = (files: string[]) =>
      new Set(
        files.flatMap((file) =>
          [...withoutCssComments(readFileSync(file, "utf8")).matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)].map((match) => match[1]!),
        ),
      );
    const uiCustomProperties = declaredIn(readCssFiles(uiStylesRoot));
    // @k2b/ui v2 keeps its tokens beside its primitives (`src/v2/v2.css`). Cloud's shared stylesheets read them, to hand
    // a v2 page its app colour, and so does a screen ported from its mockup in its `*.port.css`; an app's app.css builds
    // v2 with the primitives and reads no v2 token itself. The segmented control's tokens are one file for v1 and v2,
    // which lies with the v1 styles.
    const uiV2CustomProperties = declaredIn([
      ...readCssFiles(join(packagesRoot, "ui", "src", "v2")),
      ...readCssFiles(uiStylesRoot).filter((file) => file.endsWith("/segmented-tokens.css")),
    ]);
    const shared = new Set(sharedStylesheets);

    // The UI workspace controller owns these at runtime: it writes the saved and resized widths inline on each
    // workspace. Applications may each give their own workspace a different starting width below that.
    const uiRuntimeProperties = new Set(["--k2b-workspace-sidebar-width"]);
    // A v2 token's default lives in v2.css; Cloud's shared stylesheets set it for a scope of their own, such as the
    // panel's 16 px text edge or the edge of v2 blocks in a capability view, as they override the v1 theme tokens.
    for (const [property, owners] of customPropertyOwners) {
      if (owners.size < 2 || uiCustomProperties.has(property) || uiV2CustomProperties.has(property) || uiRuntimeProperties.has(property))
        continue;
      report(
        [...owners][0]!,
        `${property} has multiple owner files: ${[...owners].map((file) => relative(workspaceRoot, file)).join(", ")}`,
      );
    }

    const runtimePropertyPrefixes = ["--app-", "--color-", "--sidebar-", "--tw-", "--workspace-"];
    const componentRuntimeProperties = new Set([
      "--ac-h",
      "--md-h",
      "--audio-scale", // assistant-dictation.tsx: live waveform level per bar
      "--studio-accent-light", // StudioCard.tsx: palette selected by app id
      "--studio-secondary", // StudioCard.tsx
      "--studio-accent-dark", // StudioCard.tsx
      "--analysis-min-width", // AnalyticsView.tsx: validated layout width
      "--k2b-choice-min-width", // inputs/choice.ts: the trigger width, or the widest the open popover was
      "--mail-row-height", // MailConversationRow.tsx: measured height of a leaving row
      "--mail-tag", // MailConversationRow.tsx: the color of each tag chip
      "--mail-peer-color", // MailComposer.tsx: the caret colour of a person writing along in a shared draft
      "--mail-list-share", // MailListHandle.tsx: the person's list share in percent, rendered as a style rule
      "--cp-sidebar", // CodeProjectOverview.tsx: the resizable context column in a project
      "--gs-list-w", // global-search.port.tsx: the result list's dragged width, from the k2b-search-layout cookie
      "--mail-upload-progress", // MailComposerAttachments.tsx: how far an upload got, as the fill of its bar
      "--cloud-panel-width-set", // Layout.tsx and browser/panel-slot.ts: the panel width the reader saved
      "--assistant-waiting-accent", // AssistantWaitingStrip.tsx: the accent of the app that asks
      "--assistant-context-box-accent", // AssistantChatContextBox.tsx: the app colour of a row's tile
      "--k2b-chart-height", // @k2b/ui Chart.tsx and ChartSnapshotView.tsx: the rendered chart height
      "--notebook-chart-height", // notebooks chart-blocks.ts: the height of a drawing taller than its frame
      "--spaces-calendar-color", // Spaces calendar EventDetail.tsx and AgendaList.tsx: the color of each item's calendar
      "--annotation-color", // Notebooks lib/editor/annotations.ts and NotePreview: the person color of a commented passage
      "--ai-code-live-lines", // ai/chat/code-steps.tsx: the lines a Code file Gustav still writes will show once written
      "--cloud-search-end", // blocks/search-toggle.tsx: how far an opened table search may reach from the head's end
      "--cloud-blocks-image-ratio", // blocks/BlockTree.tsx: the place an Image block declares with its ratio
      "--cloud-blocks-color", // blocks/BlockKinds.tsx: the data colour of a list row, a place, or the app that answers
    ]);
    for (const [property, consumers] of customPropertyReferences) {
      if (property.startsWith("--k2-")) {
        for (const consumer of consumers)
          if (!shared.has(consumer) && !consumer.endsWith(".port.css"))
            report(
              consumer,
              `${property} is a @k2b/ui v2 token; only Cloud's shared stylesheets and a ported screen's *.port.css read it, an app uses the v2 primitives`,
            );
        if (!uiV2CustomProperties.has(property) && !customPropertyOwners.has(property))
          report([...consumers][0]!, `${property} is referenced but has no CSS or documented runtime owner`);
        continue;
      }
      if (customPropertyOwners.has(property) || uiCustomProperties.has(property)) continue;
      if (runtimePropertyPrefixes.some((prefix) => property.startsWith(prefix))) continue;
      if (componentRuntimeProperties.has(property)) continue;
      report([...consumers][0]!, `${property} is referenced but has no CSS or documented runtime owner`);
    }

    for (const file of appStylesheets) {
      const source = readFileSync(file, "utf8");

      const hasScopedImport = source.includes('@import "tailwindcss/utilities.css" layer(utilities);');
      const hasFullImport = source.includes('@import "tailwindcss";');
      if (!hasScopedImport || hasFullImport) {
        report(file, "app styles must use the scoped `tailwindcss/utilities.css` import");
      }

      if (!source.includes('@source "../**/*.{ts,tsx}";')) {
        report(file, "app styles must scan only their own `../**/*.{ts,tsx}` sources");
      }
      for (const match of source.matchAll(/@source\s+["'](.+?)["'];/g)) {
        if (match[1] !== "../**/*.{ts,tsx}") report(file, `cross-package or non-standard @source is forbidden: ${match[1]}`);
      }
      if (!source.includes("@custom-variant dark (&:where(.dark, .dark *));")) {
        report(file, "app styles must use the shared dark-mode variant contract");
      }
    }

    const buildSource = readFileSync(join(workspaceRoot, "packages", "cloud", "scripts", "build.ts"), "utf8");
    const preloadSource = readFileSync(join(workspaceRoot, "packages", "cloud", "scripts", "preload.ts"), "utf8");
    for (const [file, source] of [
      [join(workspaceRoot, "packages", "cloud", "scripts", "build.ts"), buildSource],
      [join(workspaceRoot, "packages", "cloud", "scripts", "preload.ts"), preloadSource],
    ] as const) {
      if (!source.includes("src/styles/app.css") || !source.includes("plugins: [tailwind]")) {
        report(file, "production and development must both build the app-owned src/styles/app.css with Tailwind");
      }
    }

    return findings;
  },
};
