import type { ChartShowcaseKind } from "../demo-sections/charts/examples";
import { kindGuidance } from "../demo-sections/charts/guidance";
import { type Json, shortened } from "../demo-sections/charts/shortened";
import { v2Props } from "../topics/build-results";
import { propsMarkdown, tableCell } from "../topics/topic-markdown";

/** Kinds that are no `Chart.<Name>` of their own. */
const parts: Readonly<Record<string, readonly string[]>> = {
  dots: ["Chart.Bar"],
  balance: ["BalanceSummary"],
  budget: ["BudgetList"],
  flow: ["FlowAmount"],
  stats: ["StatGrid", "StatCell"],
  table: ["DataTable"],
};

/** The components a kind is drawn with, as the props tables name them. */
export const chartParts = ({ kind }: ChartShowcaseKind): readonly string[] =>
  parts[kind] ?? [`Chart.${kind[0]!.toUpperCase()}${kind.slice(1)}`];

/** The description chats and dashboards draw the kind from: its own option names and one example. */
export const chartJsonMarkdown = (kind: ChartShowcaseKind) =>
  [
    "Chats and dashboards draw it from a description that holds only data. Its options differ from the props above.",
    [
      "| Option | Type | What it does |",
      "| --- | --- | --- |",
      ...kindGuidance(kind).options.map(
        ({ name, type, description }) => `| \`${name}\` | \`${tableCell(type)}\` | ${tableCell(description)} |`,
      ),
    ].join("\n"),
    `\`\`\`json\n${JSON.stringify(shortened(kind.examples[0]!.spec as Json), null, 2)}\n\`\`\``,
  ].join("\n\n");

/** What follows the example on the page of a kind, for search, MCP and llms.txt. */
export const chartKindMarkdown = (kind: ChartShowcaseKind) => {
  const { useFor, avoidFor, a11y } = kindGuidance(kind);
  const list = (items: readonly string[]) => items.map((item) => `- ${item}`).join("\n");
  return [
    "## Use it for",
    list(useFor),
    "## Avoid it for",
    list(avoidFor),
    "## Keyboard and screen reader",
    list(a11y),
    "## Props",
    ...chartParts(kind).map((name) => propsMarkdown(v2Props[name]!)),
    "## As JSON",
    chartJsonMarkdown(kind),
  ].join("\n\n");
};
