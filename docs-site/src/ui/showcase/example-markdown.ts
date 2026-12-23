import { showcaseTemplates } from "../topics/build-results";
import { printCode } from "./code/template";
import { showcases } from "./components";
import { variantValues } from "./values";

/** The example for search, MCP and llms.txt: the first variant as code, and what sets the others apart from it. */
export function exampleMarkdown(slug: string): string {
  const item = showcases[slug];
  const template = showcaseTemplates[slug];
  if (!item || !template) return "";
  const [first, ...others] = Object.keys(item.variants);
  const code = printCode(template, variantValues(item, first!), item.defaults ?? {});
  const changes = (name: string) =>
    Object.entries(item.variants[name]!)
      .map(([option, value]) => `\`${option}: ${JSON.stringify(value)}\``)
      .join(", ");
  return [
    `## Example: ${first}`,
    item.lead,
    `\`\`\`tsx\n${code}\n\`\`\``,
    ...(others.length ? ["Its variants differ in:", others.map((name) => `- ${name}: ${changes(name)}`).join("\n")] : []),
  ].join("\n\n");
}
