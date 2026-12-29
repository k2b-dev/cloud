import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { buildAiCapabilityCatalog } from "../packages/cloud/src/ai/capabilities";
import type { AiTurnBlock, AiWireEvent } from "../packages/cloud/src/ai/protocol";
import { capabilityResultView } from "../packages/cloud/src/ai/result-view";
import { launchBrowser, pageErrors, settled } from "../packages/ui/test/browser";
import { callExampleApp, EXAMPLE_APP_VERSIONS, type ExampleAppVersion, exampleApp, exampleAppEntry } from "./fixtures/example-app";

const root = resolve(import.meta.dir, "..");
const ui = resolve(root, "packages/ui");
const cloud = resolve(root, "packages/cloud");
/** Set it to a folder to keep a picture of every state. */
const shots = process.env.EXAMPLE_APP_SHOTS;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  // The timeline of the chat as its own browser tests draw it.
  const build = await Bun.build({
    entrypoints: [resolve(cloud, "src/ai/chat/live-turn.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "example-app-chat",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "The chat could not be built");
  const script = await build.outputs[0]!.text();
  const styles = await Bun.build({ entrypoints: [resolve(cloud, "src/styles/global.css")], plugins: [tailwind] });
  if (!styles.success) throw new AggregateError(styles.logs, "The styles could not be built");
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  const css = `${fonts}\n@layer properties, theme, base, components, utilities;\n${await styles.outputs[0]!.text()}`;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: ({ url }) => {
      const { pathname } = new URL(url);
      if (pathname === "/harness.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (pathname === "/style.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", pathname.slice(4))));
      if (pathname !== "/") return new Response(null, { status: 404 });
      return new Response(
        '<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body class="k2b-ui" style="margin:0"><script type="module" src="/harness.js"></script></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type PlantList = { data: { id: string }[]; refs: { id: string; title: string }[] };
/**
 * What a model says after it received the result: each thing with the title that came with its reference. The integration
 * test shows that the model really receives it. The text comes from the result alone, so a lost one cannot stay unseen.
 */
const answerFrom = ({ data, refs }: PlantList) =>
  `These plants grow here: ${data.map(({ id }) => refs.find((ref) => ref.id === id)?.title ?? "?").join(", ")}.`;

/** The turn in which the model listed the plants and then answered in words. */
const turn = async (version: ExampleAppVersion): Promise<AiTurnBlock[]> => {
  const example = exampleApp(version, { id: "greenhouse" });
  const tool = buildAiCapabilityCatalog([exampleAppEntry(example)], "en").find(({ name }) => name === "greenhouse.plant.list")!;
  const result = await callExampleApp(example, "plant.list", {});
  const view = capabilityResultView(result, tool.name);
  return [
    {
      id: "plants",
      kind: "tool",
      callId: "plants",
      name: tool.name,
      args: {},
      status: "completed",
      result,
      ...(view ? { view } : {}),
      presentation: {
        kind: "capability",
        appId: tool.appId,
        appName: tool.display.appName,
        appIcon: tool.app.appIcon,
        title: tool.display.title,
        capabilityKind: tool.kind,
        ...(tool.display.doneTitle ? { doneTitle: tool.display.doneTitle } : {}),
      },
    },
    { id: "answer", kind: "text", text: answerFrom(result as PlantList) },
  ];
};

for (const version of EXAMPLE_APP_VERSIONS)
  for (const width of [1440, 390])
    test(`the chat shows the result of the ${version} example app ${version === "full" ? "as its view" : "as text"} (${width}px)`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 780 }, reducedMotion: "reduce" });
      const errors = pageErrors(page);
      try {
        await page.goto(server.url.href);
        await page.waitForFunction(() => "emit" in window);
        const event: AiWireEvent = {
          v: 1,
          conversationId: "chat",
          turnId: "turn",
          attempt: 1,
          seq: 1,
          type: "turn_started",
          modelId: "example",
          providerModel: "example",
          blocks: await turn(version),
        };
        await page.evaluate((value) => (window as unknown as { emit: (event: unknown) => void }).emit(value), event);
        await page.getByText("These plants grow here: Tomato by the door, Basil in the corner, Old fern.").waitFor({ timeout: 10_000 });
        const table = page.getByRole("table");
        if (version === "full") {
          await table.waitFor();
          expect(await table.innerText()).toContain("Tomato by the door");
          expect(await table.innerText()).toContain("South bed");
        } else {
          expect(await table.count()).toBe(0);
        }
        // The step itself stands in the work, in the words that the app has for it.
        await page.locator(".ai-turn-work > summary").click();
        const step = page.locator(".ai-work-step");
        await step.waitFor();
        expect(await step.innerText()).toContain(version === "full" ? "Listed plants" : "List plants");
        await settled(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: resolve(shots, `example-app-${version}-${width}.png`) });
        }
      } finally {
        await page.close();
      }
    });
