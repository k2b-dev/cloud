import { bindView } from "../blocks/bind";
import { type Block, type BlockInput, type BlockView, BlockViewSchema, CodeChartDescriptionSchema } from "../blocks/schema";
import { validateBlocks } from "../blocks/validate";
import { CAPABILITY_MAX_RESULT_BYTES } from "../contracts/capability-limits";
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
  blocks_data_only: "A view holds plain JSON data: text, numbers, booleans, null, lists and objects.",
  blocks_unknown_field: "A block has a field its kind does not know; remove it.",
};

/** Gustav's lines are straight with a point on every value unless he says otherwise (`gustavLine`). */
const straight = (block: BlockInput): BlockInput =>
  block.kind === "Section"
    ? { ...block, children: block.children.map(straight) }
    : block.kind === "Chart" && block.description
      ? { ...block, description: gustavLine(block.description) }
      : block;

type Issue = { path: PropertyKey[]; message: string; code?: string; errors?: Issue[][] };
/** At most this many issues go back to the model: enough to fix a view, never a schema dump. */
const MAX_ISSUES = 8;
/**
 * All issue text together. Paths and messages echo the view's own keys, which in a code run may be data such as an
 * email address, so every line is cut to its share and the whole stays small.
 */
const MAX_ISSUE_TEXT = 1_600;
const MAX_LINE = MAX_ISSUE_TEXT / MAX_ISSUES;
const bounded = (lines: readonly string[]): string[] =>
  lines.slice(0, MAX_ISSUES).map((line) => (line.length <= MAX_LINE ? line : `${line.slice(0, MAX_LINE - 1)}…`));

/**
 * The issues of one parse as `path: message` lines. A union names the branch whose `kind` matched, so a Table with a
 * wrong column reads as that column's problem instead of every block kind the value is not.
 */
const issueLines = (issues: readonly Issue[], base: PropertyKey[] = []): string[] =>
  issues.flatMap((issue) => {
    const path = [...base, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors?.length) {
      const branch = issue.errors.find((errors) => !errors.some((error) => error.path.length === 1 && error.path[0] === "kind"));
      if (branch) return issueLines(branch, path);
      return [`${path.map(String).join(".") || "view"}: Unknown or misspelt kind; use one of ${BLOCK_KINDS}.`];
    }
    return [`${path.map(String).join(".") || "view"}: ${issue.message}`];
  });
const BLOCK_KINDS = "Section, Text, Heading, Notice, Stats, Detail, Table, Chart, Cards, Link, Choice";

/** The first key a schema dropped, as a path; portable chart schemas strip unknown keys instead of naming them. */
const droppedKey = (original: unknown, parsed: unknown, path: PropertyKey[]): PropertyKey[] | undefined => {
  if (!original || typeof original !== "object") return undefined;
  for (const [key, value] of Object.entries(original)) {
    const kept = parsed && typeof parsed === "object" ? Object.getOwnPropertyDescriptor(parsed, key) : undefined;
    if (!kept) return [...path, key];
    const deeper = droppedKey(value, kept.value, [...path, key]);
    if (deeper) return deeper;
  }
  return undefined;
};

/** Every chart description of a view checked on its own, so its issues name the chart's own path. */
const chartIssues = (blocks: readonly unknown[], base: PropertyKey[]): string[] =>
  blocks.flatMap((block, index) => {
    if (!block || typeof block !== "object") return [];
    const node = block as { kind?: unknown; children?: unknown; description?: unknown };
    const path = [...base, index];
    if (node.kind === "Section" && Array.isArray(node.children)) return chartIssues(node.children, [...path, "children"]);
    if (node.kind !== "Chart" || node.description === undefined) return [];
    const parsed = CodeChartDescriptionSchema.safeParse(node.description);
    if (!parsed.success) return issueLines(parsed.error.issues as Issue[], [...path, "description"]);
    const dropped = droppedKey(node.description, parsed.data, [...path, "description"]);
    return dropped ? [`${dropped.map(String).join(".")}: Unknown field; remove it.`] : [];
  });

/** One Gustav view, bound and checked for the chat; `issues` say what to change, each with its path. */
export function checkGustavView(value: unknown): { view: BlockView } | { issues: string[] } {
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return { issues: [issueText.blocks_data_only!] };
  }
  if (bytes > CAPABILITY_MAX_RESULT_BYTES)
    return {
      issues: [
        `view: ${Math.ceil(bytes / 1024)} KiB; a view holds at most ${CAPABILITY_MAX_RESULT_BYTES / 1024} KiB. Aggregate rows or shorten text.`,
      ],
    };
  const parsed = BlockViewSchema.safeParse(value);
  if (!parsed.success) return { issues: bounded(issueLines(parsed.error.issues as Issue[])) };
  const charts = chartIssues(parsed.data.blocks, ["blocks"]);
  if (charts.length) return { issues: bounded(charts) };
  try {
    const blocks = validateBlocks(bindView(parsed.data, {}).blocks, "result", context);
    const answered = (nodes: readonly Block[]): boolean =>
      nodes.some((node) => (node.kind === "Choice" && node.then !== undefined) || (node.kind === "Section" && answered(node.children)));
    if (answered(blocks)) throw new Error("blocks_then_query");
    return { view: { version: 1, blocks: parsed.data.blocks.map(straight) } };
  } catch (error) {
    // Binding parses the whole tree again; its error is a schema dump, not a message for the model.
    const code = error instanceof Error && /^blocks_[a-z_]+$/.test(error.message) ? error.message : "";
    return { issues: [issueText[code] ?? "The view was rejected; check each block's fields against the show tool's description."] };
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
