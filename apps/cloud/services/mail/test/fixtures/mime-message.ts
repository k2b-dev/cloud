/**
 * Builds a message from its parts, together with what an IMAP server says about it: the body structure in ImapFlow's
 * form and the answer to a request for one body section. All content is generated.
 */
export type MimePart = {
  type: string;
  parameters?: Record<string, string>;
  disposition?: string;
  filename?: string;
  encoding?: string;
  contentId?: string;
  /** Header lines as they are, in place of the ones above. The structure still says what the fields above say. */
  rawHeaders?: string[];
  /** The content as sent, or the parts of a multipart. */
  content?: string | Buffer;
  children?: MimePart[];
  preamble?: string;
  epilogue?: string;
};

export type BuiltMimeMessage = {
  source: Buffer;
  structure: Record<string, unknown>;
  /** The answer to a body section such as `HEADER`, `1.2.MIME` or `1.2`. */
  section: (key: string) => Buffer | undefined;
};

/** Base64 in lines of 76 characters, as mail programs write it. */
export const base64Lines = (content: string | Buffer): string =>
  (
    Buffer.from(content)
      .toString("base64")
      .match(/.{1,76}/g) ?? []
  ).join("\r\n");

const headerLines = (part: MimePart): string[] => {
  if (part.rawHeaders) return part.rawHeaders;
  const parameters = Object.entries(part.parameters ?? {}).map(([name, value]) => `; ${name}="${value}"`);
  return [
    ...(part.type ? [`Content-Type: ${part.type}${parameters.join("")}`] : []),
    ...(part.encoding ? [`Content-Transfer-Encoding: ${part.encoding}`] : []),
    ...(part.disposition ? [`Content-Disposition: ${part.disposition}${part.filename ? `; filename="${part.filename}"` : ""}`] : []),
    ...(part.contentId ? [`Content-ID: <${part.contentId}>`] : []),
  ];
};

export const buildMimeMessage = (headers: string[], root: MimePart): BuiltMimeMessage => {
  const sections = new Map<string, Buffer>();
  const build = (part: MimePart, path: number[]): { content: Buffer; structure: Record<string, unknown> } => {
    const structure: Record<string, unknown> = {
      ...(path.length > 0 ? { part: path.join(".") } : {}),
      type: part.type || "text/plain",
      ...(part.parameters ? { parameters: part.parameters } : {}),
      ...(part.disposition ? { disposition: part.disposition } : {}),
      ...(part.filename ? { dispositionParameters: { filename: part.filename } } : {}),
      ...(part.contentId ? { id: `<${part.contentId}>` } : {}),
    };
    if (!part.children) {
      const content = Buffer.from(part.content ?? "");
      return { content, structure: { ...structure, encoding: part.encoding ?? "7bit", size: content.length } };
    }
    const boundary = part.parameters?.boundary ?? "";
    const chunks: Buffer[] = [Buffer.from(part.preamble ? `${part.preamble}\r\n` : "")];
    const childNodes = part.children.map((child, index) => {
      const childPath = [...path, index + 1];
      const built = build(child, childPath);
      const header = Buffer.from(`${headerLines(child).join("\r\n")}${headerLines(child).length > 0 ? "\r\n" : ""}\r\n`);
      sections.set(`${childPath.join(".")}.MIME`, header);
      sections.set(childPath.join("."), built.content);
      chunks.push(Buffer.from(`--${boundary}\r\n`), header, built.content, Buffer.from("\r\n"));
      return built.structure;
    });
    chunks.push(Buffer.from(`--${boundary}--\r\n${part.epilogue ?? ""}`));
    return { content: Buffer.concat(chunks), structure: { ...structure, childNodes } };
  };
  const { content, structure } = build(root, []);
  const header = Buffer.from(`${[...headers, "MIME-Version: 1.0", ...headerLines(root)].join("\r\n")}\r\n\r\n`);
  sections.set("HEADER", header);
  return { source: Buffer.concat([header, content]), structure, section: (key) => sections.get(key) };
};
