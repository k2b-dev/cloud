import { expect, test } from "bun:test";
import { z } from "zod";
import { capabilityResultView, modelCapabilityResult } from "./result-view";
import { CloudAiShowInputSchema, createCloudAiShowTool } from "./show-tool";

const tool = createCloudAiShowTool();
const context = { actor: { kind: "system" } } as never;
const run = (blocks: unknown[]) => {
  if (tool.location !== "server") throw new Error("Expected server tool");
  return tool.run({ blocks: blocks as Record<string, unknown>[] }, context);
};
const table = {
  kind: "Table",
  title: "Offene Rechnungen",
  columns: [
    { path: ["customer"], label: "Kunde" },
    { path: ["amount"], label: "Betrag", type: "amount", format: { style: "currency", currency: "EUR" } },
  ],
  rows: [{ customer: "Acme", amount: 1200 }],
};

test("the tool schema stays a small loose list the provider can read; the shared validator decides", () => {
  const schema = JSON.stringify(z.toJSONSchema(CloudAiShowInputSchema));
  expect(schema.length).toBeLessThan(2_000);
  expect(tool.def.description).toContain("Choice");
  expect(tool.def.description).toContain("No HTML");
  expect(CloudAiShowInputSchema.safeParse({ blocks: [] }).success).toBe(false);
});

test("a table, key figures and a chart become Gustav's view: people see the blocks, the model a short summary", async () => {
  const chart = {
    kind: "Chart",
    description: {
      kind: "line",
      title: "Saldo",
      series: [
        {
          label: "Saldo",
          data: [
            { x: 1, y: 2 },
            { x: 2, y: 3 },
          ],
        },
      ],
    },
  };
  const stats = { kind: "Stats", items: [{ label: "Offen", value: 3, icon: "ti ti-receipt" }] };
  const result = await run([{ kind: "Section", title: "Rechnungen", children: [stats, table] }, chart]);
  expect(result).toMatchObject({ displayed: true, data: {} });
  const view = capabilityResultView(result);
  expect(view?.blocks.map((block) => block.kind)).toEqual(["Section", "Chart"]);
  // Gustav's lines are straight with a point on every value unless he says otherwise.
  expect(view?.blocks[1]).toMatchObject({ description: { smooth: false, points: true } });
  const model = modelCapabilityResult(result) as Record<string, unknown>;
  expect(model).not.toHaveProperty("view");
  expect(typeof model.viewSummary).toBe("string");
});

test.each([
  [
    "a Code page form",
    { kind: "Form", title: "F", action: "/x", fields: [{ name: "a", label: "A", type: "text" }], submit: "Go" },
    "Form, Button and Draft",
  ],
  ["a review draft", { kind: "Draft", fields: [{ name: "a", label: "A", type: "text" }] }, "Form, Button and Draft"],
  ["a link to an app path", { kind: "Link", label: "Open", href: "/mail/inbox" }, "https: address or a Cloud resource link"],
  ["a column by key", { ...table, columns: [{ key: "customer", label: "Kunde" }] }, "names a path"],
  ["an image", { kind: "Image", src: "/files/a.png", alt: "A" }, "Image blocks"],
  ["a binding", { ...table, rows: { from: ["rows"] } }, "bind no data"],
])("rejects %s with what to change", async (_name, block, message) => {
  await expect(run([block])).rejects.toThrow(message);
});

test("a view asks at most one question; resource and https links stay", async () => {
  const choice = {
    kind: "Choice",
    id: "pick",
    title: "Welche?",
    mode: "many",
    submit: "Weiter",
    options: [{ id: "a", label: "A" }],
    option: { id: ["id"], title: ["label"] },
  };
  await expect(run([choice, { ...choice, id: "again" }])).rejects.toThrow("at most one Choice");
  await expect(
    run([
      { kind: "Link", label: "Rechnung", href: "/open/finance.invoice/~inv_1" },
      { kind: "Link", label: "Quelle", href: "https://example.com/report" },
      choice,
    ]),
  ).resolves.toMatchObject({ displayed: true });
});

test("an unknown block names its path", async () => {
  await expect(run([{ kind: "Html", html: "<b>x</b>" }])).rejects.toThrow(/View rejected: blocks\.0/);
});
