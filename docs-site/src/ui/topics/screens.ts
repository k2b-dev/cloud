import screensMarkdown from "./screens.md" with { type: "text" };
import { exampleMarkdown, parseTopic, recipeFile } from "./topic-markdown";

export const screensPath = "/v2/screens";
export const screensHref = `/en/ui${screensPath}`;
const catalog = parseTopic(screensMarkdown);
export const screens = catalog.sections.map(({ heading: title, blocks }) => {
  const examples = blocks.filter((block) => block.kind === "example");
  if (examples.length !== 1) throw new Error(`Expected one recipe for "${title}" in screens.md`);
  const { example } = examples[0]!;
  const { recipe } = example;
  const prose = blocks.flatMap((block) => (block.kind === "markdown" ? [block.text] : []));
  return {
    title,
    recipe,
    blocks,
    path: `${screensPath}/${recipe}`,
    href: `${screensHref}/${recipe}`,
    markdown: [`# ${title}`, ...prose, exampleMarkdown(example)].join("\n\n"),
  };
});

export const screenLink = ({ title, href, recipe }: (typeof screens)[number]) => `- [${title}](${href}) (\`${recipeFile(recipe).path}\`)`;
export const screenLinks = screens.map(screenLink);
export const screenIndex = { title: catalog.title, lead: catalog.lead };
