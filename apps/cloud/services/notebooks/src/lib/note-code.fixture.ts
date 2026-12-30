const indent = (by: string, text: string) =>
  text
    .split("\n")
    .map((line) => by + line)
    .join("\n");
const inQuote = (text: string) => indent("> ", text);

/** A link, a file, an open and a done task, as a text shows them and as an example in code shows them. */
export const sampleOf = (note: string, file: string) => `- [ ] Open\n- [x] Done\n\n[Note](note://${note}) [file.txt](attach://${file})`;
const line = (note: string, file: string) => `[Note](note://${note}) [file.txt](attach://${file})`;

/** Every way a text can hold code, each around a link to `note`, a file and tasks. */
export const CODE_KINDS: Record<string, (note: string, file: string) => string> = {
  "three backticks": (...ids) => `\`\`\`\n${sampleOf(...ids)}\n\`\`\``,
  tildes: (...ids) => `~~~\n${sampleOf(...ids)}\n~~~`,
  "a language": (...ids) => `\`\`\`md\n${sampleOf(...ids)}\n\`\`\``,
  "a shorter line inside": (...ids) => `\`\`\`\`\n\`\`\`\n${sampleOf(...ids)}\n\`\`\`\n${sampleOf(...ids)}\n\`\`\`\``,
  "a line with a language inside": (...ids) => `\`\`\`\n\`\`\`js\n${sampleOf(...ids)}\n\`\`\``,
  "a line of the other mark inside": (...ids) => `\`\`\`\n~~~\n${sampleOf(...ids)}\n\`\`\``,
  "never closed": (...ids) => `\`\`\`\n${sampleOf(...ids)}`,
  "in a list item": (...ids) => `- Item\n\n${indent("  ", `\`\`\`\n${sampleOf(...ids)}\n\`\`\``)}`,
  "as a list item": (...ids) => `- \`\`\`\n${indent("  ", sampleOf(...ids))}\n  \`\`\``,
  "in a quote": (...ids) => inQuote(`\`\`\`\n${sampleOf(...ids)}\n\`\`\``),
  "never closed in a quote": (...ids) => inQuote(`\`\`\`\n${sampleOf(...ids)}`),
  "in a list in a quote": (...ids) => inQuote(`- Item\n\n${indent("  ", `\`\`\`\n${sampleOf(...ids)}\n\`\`\``)}`),
  indented: (...ids) => indent("    ", sampleOf(...ids)),
  "one backtick at the start": (...ids) => `\`${line(...ids)}\` is the word`,
  "one backtick in the middle": (...ids) => `The word \`${line(...ids)}\` is it`,
  "two backticks at the start": (...ids) => `\`\`${line(...ids)} \` \`\` is the word`,
  "two backticks in the middle": (...ids) => `The word \`\`${line(...ids)}\`\` is it`,
  "three backticks at the start": (...ids) => `\`\`\`${line(...ids)}\`\`\` is the word`,
  "three backticks in the middle": (...ids) => `The word \`\`\`${line(...ids)}\`\`\` is it`,
  "a box in a line": (...ids) => `- \`[ ] Open\` \`${line(...ids)}\``,
};

/** The code with a sample above and below it: a blank line apart, or directly at it. */
export const aroundCode = (code: string, apart: boolean) => {
  const [above, below] = [sampleOf("Above1", "FileA1"), sampleOf("Below1", "FileB1")];
  const gap = apart ? "\n\n" : "\n";
  return `${above}${gap}${code}${gap}${below}`;
};
