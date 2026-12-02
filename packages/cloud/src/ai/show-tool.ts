import { z } from "zod";
import { BLOCK_LIMITS, BlockViewSchema } from "../blocks/schema";
import { checkGustavView } from "./gustav-views";
import { defineAiTool } from "./tools";

/**
 * The blocks as the model writes them: the input stays a loose list, because the recursive block schema with every
 * chart kind is far larger than a tool schema should be. The shared validator checks each call and names what to fix.
 */
export const CloudAiShowInputSchema = z.object({
  blocks: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(BLOCK_LIMITS.nodes)
    .describe(
      'Capability view blocks, e.g. [{"kind":"Table","title":"Open invoices","columns":[{"path":["customer"],"label":"Customer"},{"path":["amount"],"label":"Amount","type":"amount","format":{"style":"currency","currency":"EUR"}}],"rows":[{"customer":"Acme","amount":1200}]}]',
    ),
});
export const CloudAiShowOutputSchema = z.object({ displayed: z.literal(true), view: BlockViewSchema, data: z.object({}) });

export const createCloudAiShowTool = () =>
  defineAiTool({
    name: "show",
    description: `Show a view in the chat with the same blocks an app's result uses, written inline, without data bindings. Blocks: Section {title, description?, icon?, color?, children}; Text {text, format?: "markdown"}; Heading {text, level?}; Notice {tone: info|success|warning|danger, title, text?}; Stats {items: [{label, value, format?, icon?: "ti ti-<name>", delta?: {value, unit?: "points", better?: up|down}, compare?, note?, trend?}]} (1..6); Detail {title, items: [{label, value, before?, format?}]}; Table {title, subtitle?, columns: [{path: ["key"], label, type?: text|number|date|datetime|status|bar|amount|flow|delta, format?, states?, priority?}], rows, empty?, search?} (at most ${BLOCK_LIMITS.rows} rows, ${BLOCK_LIMITS.columns} columns); Cards {title, items, card: {id, title, subtitle?, facts?, href?}}; Link {label, href: https: or /open/<type>/~<id>}; Chart {description} with a chart description as the chart tool takes it. To ask the person, add one Choice {id, title, description?, mode: one|many, options, option: {id: ["id"], title: ["label"], subtitle?}, submit}: their answer comes back to you as their next message; Choice has no then. Values computed in code_run use cloud.view in the script instead. No HTML: interactive tools and pages belong to lasting Code.`,
    inputSchema: CloudAiShowInputSchema,
    outputSchema: CloudAiShowOutputSchema,
    approval: "never",
    promptHint:
      "show a table, record, key figures, cards or links you already have as a view in the chat, or ask the person to pick options with a Choice; their answer arrives as their reply.",
  }).server(async (input) => {
    const checked = checkGustavView({ version: 1, blocks: input.blocks });
    if ("issues" in checked) throw new Error(`View rejected: ${checked.issues.join(" ")}`);
    return { displayed: true as const, view: checked.view, data: {} };
  });
