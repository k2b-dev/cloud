import { expect, test } from "bun:test";
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rule } from "./css";

const root = resolve(import.meta.dir, "../..");

const check = async (property: string, uiCss = "", appOverrides: Record<string, string> = {}, entryCss = "", portCss = "") => {
  const fixture = await mkdtemp(join(tmpdir(), "cloud-css-check-"));
  try {
    for (const directory of ["packages/cloud/src", "packages/cloud/scripts", "packages/ui/src", "apps/cloud/services/example/src/styles"])
      await mkdir(join(fixture, directory), { recursive: true });
    for (const path of ["packages/cloud/src/styles", "packages/ui/src/styles", "packages/ui/src/fonts", "packages/ui/src/v2"])
      await cp(join(root, path), join(fixture, path), { recursive: true });
    await writeFile(
      join(fixture, "package.json"),
      JSON.stringify({
        workspaces: {
          packages: [
            "packages/cloud",
            "packages/ui",
            "apps/cloud/services/example",
            ...Object.keys(appOverrides).map((name) => `apps/cloud/services/${name}`),
          ],
        },
      }),
    );
    for (const name of ["build.ts", "preload.ts"])
      await writeFile(join(fixture, "packages/cloud/scripts", name), "// src/styles/app.css plugins: [tailwind]\n");
    await writeFile(join(fixture, "packages/ui/src/styles/fixture.css"), uiCss);
    await appendFile(join(fixture, "packages/ui/src/styles/index.css"), `\n${entryCss}\n`);
    await writeFile(
      join(fixture, "apps/cloud/services/example/src/styles/app.css"),
      `@import "tailwindcss/utilities.css" layer(utilities);
@source "../**/*.{ts,tsx}";
@custom-variant dark (&:where(.dark, .dark *));
.example { color: var(${property}); }
`,
    );
    // a screen ported from its mockup keeps its CSS beside it (accounts) or under styles (tools)
    if (portCss) {
      await mkdir(join(fixture, "apps/cloud/services/example/src/frontend/overview"), { recursive: true });
      await writeFile(join(fixture, "apps/cloud/services/example/src/frontend/overview/overview.port.css"), portCss);
    }
    for (const [name, css] of Object.entries(appOverrides)) {
      const directory = join(fixture, "apps/cloud/services", name, "src/styles");
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, "app.css"),
        `@import "tailwindcss/utilities.css" layer(utilities);
@source "../**/*.{ts,tsx}";
@custom-variant dark (&:where(.dark, .dark *));
${css}
`,
      );
    }
    const findings = await rule.run({ workspaceRoot: fixture, fix: false, flags: new Set() });
    return findings.map((finding) => finding.message);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
};

test("CSS check names an !important that the bundler drops on the way to the built page", async () => {
  const css = ".k2b-ui .a { width: 1px !important; inset-inline-start: 0 !important; }";
  expect(await check("--k2b-surface-muted", css)).toEqual([
    "the bundler drops this !important, so write it without this logical property: inset-inline-start: 0 !important",
  ]);
});

test("CSS check recognizes UI-owned semantic tokens used by applications", async () => {
  expect(await check("--k2b-surface-muted")).toEqual([]);
});

// Cloud's shared stylesheets read v2 tokens to hand a v2 page its app colour (the real global.css is in every fixture
// here, so it passes in all of them); an app's stylesheet that reads one is a finding, owned by v2 or by Cloud.
test("CSS check lets only Cloud's shared stylesheets read the tokens of @k2b/ui v2", async () => {
  for (const property of ["--k2-surface", "--k2-app"])
    expect(await check(property)).toEqual([
      `${property} is a @k2b/ui v2 token; only Cloud's shared stylesheets and a ported screen's *.port.css read it, an app uses the v2 primitives`,
    ]);
});

// The mockup-port standard maps a screen's values to the v2 tokens in its own `<screen>.port.css`: reading them there is
// the point. An unknown token stays a finding, and the app's own app.css still reads none. Each run of the check reads
// all styles of the repository, so each has a test of its own.
test("CSS check lets a ported screen's *.port.css read the v2 tokens", async () => {
  const port = ".ov { color: var(--k2-text); padding: 0 var(--k2-edge); border-top: var(--k2-hairline); }";
  expect(await check("--k2b-surface-muted", "", {}, "", port)).toEqual([]);
});

test("CSS check still names a v2 token in a *.port.css that does not exist", async () => {
  expect(await check("--k2b-surface-muted", "", {}, "", ".ov { color: var(--k2-txet); }")).toEqual([
    "--k2-txet is referenced but has no CSS or documented runtime owner",
  ]);
});

// app.css is no port: its reader learns where the port's CSS goes
test("CSS check sends an app.css that reads a v2 token to a ported screen's *.port.css", async () => {
  expect(await check("--k2-surface")).toEqual([
    "--k2-surface is a @k2b/ui v2 token; only Cloud's shared stylesheets and a ported screen's *.port.css read it, an app uses the v2 primitives",
  ]);
});

// They are v2 tokens like the others, but lie with the v1 styles, in one file for both libraries.
test("CSS check knows the tokens of the segmented control in a ported screen's *.port.css", async () => {
  expect(await check("--k2b-surface-muted", "", {}, "", ".ov { background: var(--k2-seg-track); }")).toEqual([]);
});

test("applications can each override a token owned by UI", async () => {
  expect(
    await check("--k2b-text-muted", "", {
      first: ".preview { --k2b-text-muted: #52525b; }",
      second: ".selected { --k2b-text-muted: var(--k2b-text-secondary); }",
    }),
  ).toEqual([]);
});

test("applications can each start their workspace sidebar at their own width", async () => {
  expect(
    await check("--k2b-workspace-sidebar-width", "", {
      first: ".first-workspace { --k2b-workspace-sidebar-width: 16rem; }",
      second: ".second-workspace { --k2b-workspace-sidebar-width: 248px; }",
    }),
  ).toEqual([]);
});

test("application-owned tokens still need a single owner", async () => {
  expect(
    await check("--example-ink", "", {
      first: ".preview { --example-ink: black; }",
      second: ".selected { --example-ink: gray; }",
    }),
  ).toContain(
    "--example-ink has multiple owner files: apps/cloud/services/first/src/styles/app.css, apps/cloud/services/second/src/styles/app.css",
  );
});

test("CSS check still rejects undeclared UI tokens", async () => {
  expect(await check("--k2b-missing-token")).toContain("--k2b-missing-token is referenced but has no CSS or documented runtime owner");
});

test("CSS comments do not declare a token owner", async () => {
  expect(await check("--k2b-comment-only", "/* .k2b-ui { --k2b-comment-only: red; } */")).toContain(
    "--k2b-comment-only is referenced but has no CSS or documented runtime owner",
  );
});

test("CSS check rejects removed detail utilities in application JSX", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "cloud-css-check-"));
  try {
    for (const directory of ["packages/cloud/src/styles", "packages/cloud/scripts", "packages/ui/src", "apps/cloud/services/example/src"])
      await mkdir(join(fixture, directory), { recursive: true });
    for (const path of ["packages/cloud/src/styles", "packages/ui/src/styles", "packages/ui/src/fonts", "packages/ui/src/v2"])
      await cp(join(root, path), join(fixture, path), { recursive: true });
    await writeFile(
      join(fixture, "package.json"),
      JSON.stringify({ workspaces: { packages: ["packages/cloud", "packages/ui", "apps/cloud/services/example"] } }),
    );
    for (const name of ["build.ts", "preload.ts"])
      await writeFile(join(fixture, "packages/cloud/scripts", name), "// src/styles/app.css plugins: [tailwind]\n");
    await writeFile(
      join(fixture, "apps/cloud/services/example/src/Page.tsx"),
      'export const Page = () => <div class="detail-stack">x</div>;\n',
    );
    const findings = await rule.run({ workspaceRoot: fixture, fix: false, flags: new Set() });
    expect(findings.map((finding) => finding.message)).toContain("removed detail-* utility at line 1");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("CSS check accepts --ui-focus only as a box-shadow", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "cloud-css-check-"));
  try {
    for (const directory of ["packages/cloud/src/styles", "packages/cloud/scripts", "packages/ui/src", "apps/cloud/services/example/src"])
      await mkdir(join(fixture, directory), { recursive: true });
    for (const path of ["packages/cloud/src/styles", "packages/ui/src/styles", "packages/ui/src/fonts", "packages/ui/src/v2"])
      await cp(join(root, path), join(fixture, path), { recursive: true });
    await writeFile(
      join(fixture, "package.json"),
      JSON.stringify({ workspaces: { packages: ["packages/cloud", "packages/ui", "apps/cloud/services/example"] } }),
    );
    for (const name of ["build.ts", "preload.ts"])
      await writeFile(join(fixture, "packages/cloud/scripts", name), "// src/styles/app.css plugins: [tailwind]\n");
    await writeFile(
      join(fixture, "apps/cloud/services/example/src/Page.tsx"),
      `export const Page = (props: { color: string }) => (
  <div class="focus-visible:outline-none focus-visible:[box-shadow:var(--ui-focus)] focus-visible:shadow-[var(--ui-focus)]">
    <div style={\`border-color:\${props.color};box-shadow:var(--ui-focus),inset 0 2px 5px black\`} />
    <div style={{ boxShadow: "var(--ui-focus)", "--ring": "var(--ui-focus)" }} />
    <div class="border border-[var(--ui-focus)] bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)]" />
    <button type="button" class="focus-visible:outline-2 focus-visible:outline-[var(--ui-focus)]" />
    <div style={{ "outline-color": "var(--ui-focus)" }} />
  </div>
);
`,
    );
    await writeFile(
      join(fixture, "apps/cloud/services/example/src/ring.ts"),
      `// Focus: var(--ui-focus) stays a box-shadow.
const palette = { color: "red" };
export const ring = "var(--ui-focus)";
export const toggled = (active: boolean) => ({ "box-shadow": active ? "none" : "var(--ui-focus)", palette });
export const paint = (element: HTMLElement) => {
  element.style.boxShadow = "var(--ui-focus)";
  element.style.borderColor = "var(--ui-focus)";
};
`,
    );
    await writeFile(join(fixture, "apps/cloud/services/example/src/Page.test.tsx"), 'expect(style).toStartWith("var(--ui-focus),");\n');
    await writeFile(
      join(fixture, "apps/cloud/services/example/src/focus.css"),
      ".row:focus-visible {\n  box-shadow:\n    var(--ui-shadow-surface),\n    var(--ui-focus);\n}\n.marquee { border: 1px solid var(--ui-focus); }\n/* Focus: keep var(--ui-focus) as box-shadow */\n",
    );
    const findings = await rule.run({ workspaceRoot: fixture, fix: false, flags: new Set() });
    const misuses = findings
      .filter((finding) => finding.message.includes("--ui-focus"))
      .map((finding) => `${finding.file!.slice(fixture.length + 1)}:${finding.line} ${finding.message.split(" ")[0]}`)
      .toSorted();
    expect(misuses).toEqual([
      "apps/cloud/services/example/src/Page.tsx:5 bg",
      "apps/cloud/services/example/src/Page.tsx:5 border",
      "apps/cloud/services/example/src/Page.tsx:6 outline",
      "apps/cloud/services/example/src/Page.tsx:7 outline-color",
      "apps/cloud/services/example/src/focus.css:6 border",
      "apps/cloud/services/example/src/ring.ts:7 borderColor",
    ]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("embeddable CSS scopes compact, multiline and adjacent rules", async () => {
  const findings = await check(
    "--k2b-text-muted",
    "",
    {},
    `
.unscoped { color: red; } .also-unscoped { color: blue; }
.k2b-ui .scoped { color: green; }
@media (width < 400px) { .nested { color: red; } }
.multiline,
.other { color: red; }
@keyframes fixture { from, to { opacity: 0; } 50%, 75% { opacity: .5; } to { opacity: 1; } }
`,
  );
  expect(findings.filter((message) => message.startsWith("selector must stay below"))).toEqual([
    "selector must stay below .k2b-ui: .unscoped",
    "selector must stay below .k2b-ui: .also-unscoped",
    "selector must stay below .k2b-ui: .nested",
    "selector must stay below .k2b-ui: .multiline,\n.other",
  ]);
});
