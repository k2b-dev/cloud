import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import type { AiTurnBlock } from "../protocol";

type ToolBlock = Extract<AiTurnBlock, { kind: "tool" }>;

const root = mkdtempSync(resolve(tmpdir(), "cloud-gustav-view-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { LocaleProvider } = await import("@k2b/ui");
const { capabilityResultView } = await import("../result-view");
const { createCloudAiShowTool } = await import("../show-tool");
const { AiTurnBlockView } = await import("./blocks");
const { AiTurnView } = await import("./turn-view");
const { layoutAiTurn } = await import("./turn-layout");
const { createAiToolDisclosureState } = await import("./tool-disclosure");

/** What `show` stores for these blocks, as the server binds it for the chat. */
const shown = async (blocks: Record<string, unknown>[], name = "show", extra: Record<string, unknown> = {}): Promise<ToolBlock> => {
  const tool = createCloudAiShowTool();
  if (tool.location !== "server") throw new Error("Expected server tool");
  const stored = await tool.run({ blocks }, { actor: { kind: "system" } } as never);
  const result = { ...extra, ...stored };
  return {
    id: `tool-${name}`,
    kind: "tool",
    callId: `${name}-1`,
    name,
    args: name === "show" ? { blocks } : { path: "/views/rechnungen-12345678.view.json" },
    status: "completed",
    result,
    view: capabilityResultView(result) ?? undefined,
  };
};
const inTurn = (blocks: AiTurnBlock[]) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(AiTurnView, {
          segment: () => ({
            id: "ai-turn:turn-1:start",
            turnId: "turn-1",
            phase: "completed",
            layout: layoutAiTurn(blocks, { phase: "completed" }),
            earlier: false,
            duration: () => null,
          }),
          disclosureState: createAiToolDisclosureState(),
        });
      },
    }),
  );
const alone = (block: AiTurnBlock) => renderToString(() => createComponent(AiTurnBlockView, { block, turnId: "turn-1" }));

const table = {
  kind: "Table",
  title: "Offene Rechnungen",
  columns: [
    { path: ["customer"], label: "Kunde" },
    { path: ["amount"], label: "Betrag", type: "amount", format: { style: "currency", currency: "EUR" } },
  ],
  rows: [
    { customer: "Acme GmbH", amount: 1200 },
    { customer: "Beta AG", amount: 480 },
  ],
};
const chart = {
  kind: "Chart",
  description: {
    kind: "bar",
    title: "Umsatz je Monat",
    data: [
      { label: "Okt", value: 3 },
      { label: "Nov", value: 4 },
    ],
  },
};

describe("Gustav's views are the shared blocks in the chat", () => {
  test.each([
    ["Table", table, "Acme GmbH"],
    ["Chart", chart, "Umsatz je Monat"],
    ["Stats", { kind: "Stats", items: [{ label: "Offene Posten", value: 3, icon: "ti ti-receipt" }] }, "Offene Posten"],
    ["Detail", { kind: "Detail", title: "Rechnung R-17", items: [{ label: "Kunde", value: "Acme GmbH" }] }, "Rechnung R-17"],
    ["Notice", { kind: "Notice", tone: "warning", title: "Zwei Rechnungen ohne Beleg" }, "Zwei Rechnungen ohne Beleg"],
  ])("a %s from show stands in the turn as the same block an app's result draws", async (kind, block, text) => {
    const html = inTurn([await shown([block])]);
    expect(html).toContain('class="cloud-capability-view"');
    expect(html).toContain(`data-kind="${kind}"`);
    expect(html).toContain(text);
    // One view, not a second copy below the step.
    expect(html.split('class="cloud-capability-view"').length - 1).toBe(1);
  });

  test("a group of charts is a Section with its charts side by side", async () => {
    const html = inTurn([
      await shown([
        {
          kind: "Section",
          title: "Kennzahlen 2026",
          children: [
            { ...chart, width: "half" },
            { ...chart, width: "half" },
          ],
        },
      ]),
    ]);
    expect(html).toContain("Kennzahlen 2026");
    expect(html.split('data-kind="Chart"').length - 1).toBe(2);
    expect(html.split('data-span="3" data-kind="Chart"').length - 1).toBe(2);
  });

  test("Gustav's question is the shared Choice; its options are the person's to answer", async () => {
    const block = await shown([
      {
        kind: "Choice",
        id: "period",
        title: "Welcher Zeitraum?",
        mode: "one",
        submit: "Auswerten",
        options: [
          { id: "q3", label: "3. Quartal" },
          { id: "q4", label: "4. Quartal" },
        ],
        option: { id: ["id"], title: ["label"] },
      },
    ]);
    const html = alone({ ...block, choice: { state: "open" } });
    expect(html).toContain('data-kind="Choice"');
    expect(html).toContain("Welcher Zeitraum?");
    expect(html).toContain("4. Quartal");
    expect(html).toContain("Auswerten");
  });

  test("a presented block view file stands as Gustav's view; a view file from before blocks keeps its own drawing", async () => {
    const presented = await shown([table], "present", {
      path: "/views/rechnungen-12345678.view.json",
      size: 400,
      mediaType: "application/json",
    });
    const html = inTurn([presented]);
    expect(html).toContain('class="cloud-capability-view"');
    expect(html).toContain('data-kind="Table"');
    expect(html).toContain("Acme GmbH");
    const legacy: ToolBlock = {
      ...presented,
      result: {
        path: "/views/umsatz-12345678.view.json",
        size: 300,
        mediaType: "application/json",
        view: { view: "chart", kind: "bar", title: "Umsatz" },
      },
      view: undefined,
    };
    const old = inTurn([legacy]);
    expect(old).not.toContain('data-kind="Table"');
    // The old file loads on demand: the frame reserves the chart under its saved title and names the file it reads.
    expect(old).toContain('aria-label="Diagramm"');
    expect(old).toContain('data-view-path="/views/umsatz-12345678.view.json"');
    expect(old).toContain("data-cloud-chart-drawing");
    expect(old).toMatch(/<h3[^>]*>Umsatz<\/h3>/);
    expect(old).toContain("Wird geladen …");
  });
});
