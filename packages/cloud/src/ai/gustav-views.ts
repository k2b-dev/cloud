import { bindView } from "../blocks/bind";
import { type Block, type BlockInput, type BlockView, BlockViewSchema } from "../blocks/schema";
import { validateBlocks } from "../blocks/validate";
import { GUSTAV_VIEW_APP } from "./gustav-view-app";
import { cardToolBlocks, chartToolBlocks, gustavLine } from "./gustav-view-blocks";

/**
 * Gustav's own visuals are the same blocks an app's result uses, checked by the same validator in the same place
 * (`result`), so a chart, table or question Gustav shows looks and behaves like one an app returns. Gustav answers for
 * no app: his views link only to `https:` addresses and Cloud resource links, show no app images, and his `Choice` has
 * no `then`, because its answer comes back to him as the person's reply.
 */
const context = { appId: GUSTAV_VIEW_APP.appId, appPrefixes: [] } as const;

/** What a rejected view tells Gustav, so he can fix the blocks himself. */
const issueText: Record<string, string> = {
  blocks_host: "Form, Button and Draft are not available in the chat, and a view holds at most one Choice.",
  blocks_foreign_path: "Links go to an https: address or a Cloud resource link such as /open/<type>/~<id>.",
  blocks_foreign_image: "Image blocks are not available in Gustav's views.",
  blocks_chart: "A Chart with a description keeps its title inside the description; one without a description needs title and empty.",
  blocks_table_columns: 'Every Table column names a path into its row, such as ["amount"], instead of a key.',
  blocks_table_cell: "A Table cell holds text, a number, a boolean, null or a list of them.",
  blocks_mapping: "A card, option or row mapping names a path whose value exists and is text.",
  blocks_duplicate_option: "Choice option ids must be unique.",
  blocks_duplicate_field: "Field names must be unique.",
  blocks_choice_target: "Cards.choose names the id of the view's Choice.",
  blocks_then_query: "Gustav's Choice has no then: the person's answer comes back to you as their reply.",
  blocks_limit: "The view has too many blocks or nests them too deep: at most 256 blocks, 12 levels.",
  blocks_binding: "Write the values into the blocks; Gustav's views bind no data.",
};

/** Gustav's lines are straight with a point on every value unless he says otherwise (`gustavLine`). */
const straight = (block: BlockInput): BlockInput =>
  block.kind === "Section"
    ? { ...block, children: block.children.map(straight) }
    : block.kind === "Chart" && block.description
      ? { ...block, description: gustavLine(block.description) }
      : block;

/** One Gustav view, bound and checked for the chat; `issues` say what to change. */
export function checkGustavView(value: unknown): { view: BlockView } | { issues: string[] } {
  const parsed = BlockViewSchema.safeParse(value);
  if (!parsed.success)
    return {
      issues: parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.map(String).join(".") || "view"}: ${issue.message}`),
    };
  try {
    const blocks = validateBlocks(bindView(parsed.data, {}).blocks, "result", context);
    const answered = (nodes: readonly Block[]): boolean =>
      nodes.some((node) => (node.kind === "Choice" && node.then !== undefined) || (node.kind === "Section" && answered(node.children)));
    if (answered(blocks)) throw new Error("blocks_then_query");
    return { view: { version: 1, blocks: parsed.data.blocks.map(straight) } };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    return { issues: [issueText[code] ?? `The view was rejected (${code || "invalid"}).`] };
  }
}

const checked = (view: BlockView | null): BlockView | null => (view && "view" in checkGustavView(view) ? view : null);

export const chartToolView = (args: unknown): BlockView | null => checked(chartToolBlocks(args));
export const cardToolView = (args: unknown): BlockView | null => checked(cardToolBlocks(args));

/** The stored result of a chart or card call: the model reads `displayed`; people see the view. */
const withView = (view: BlockView | null): { displayed: true; view?: BlockView; data?: Record<string, never> } =>
  view ? { displayed: true, view, data: {} } : { displayed: true };
export const chartToolResult = (args: unknown) => withView(chartToolView(args));
export const cardToolResult = (args: unknown) => withView(cardToolView(args));

/**
 * The title and sign of a Gustav view in the chat's result index: the first titled block names it, and its sign is the
 * one the index already reads for that kind of view (`CLOUD_AI_VIEW_ICONS`).
 */
export function gustavViewHeading(view: BlockView): { title?: string; icon: string } {
  const first = view.blocks[0];
  const inner = first?.kind === "Section" ? first.children[0] : first;
  const icon =
    inner?.kind === "Chart"
      ? "ti ti-chart-bar"
      : inner?.kind === "Table"
        ? "ti ti-table"
        : inner?.kind === "Stats"
          ? "ti ti-numbers"
          : inner?.kind === "Detail"
            ? "ti ti-list-details"
            : "ti ti-layout-cards";
  const titled = (node: typeof first): string | undefined => {
    if (!node) return undefined;
    if (node.kind === "Chart") return node.title ?? (typeof node.description?.title === "string" ? node.description.title : undefined);
    return "title" in node && typeof node.title === "string" ? node.title : undefined;
  };
  return { title: titled(first) ?? titled(inner), icon };
}
