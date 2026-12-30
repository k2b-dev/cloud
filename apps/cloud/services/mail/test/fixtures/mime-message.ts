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
  /** The answer to a body section such as `HEADER`, `TEXT`, `1.2.MIME` or `1.2`; an empty one is the message as sent. */
  section: (key: string) => Buffer | undefined;
};

/** What a server answers to one command for several body sections. */
export const answerSections = (
  message: Pick<BuiltMimeMessage, "section">,
  requests: readonly { key: string; start?: number; maxBytes: number }[],
): Map<string, Buffer> =>
  new Map(
    requests.map(({ key, start = 0, maxBytes }) => [key, message.section(key)?.subarray(start, start + maxBytes) ?? Buffer.alloc(0)]),
  );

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
  const source = Buffer.concat([header, content]);
  sections.set("HEADER", header).set("TEXT", content).set("", source);
  return { source, structure, section: (key) => sections.get(key) };
};

/**
 * What a server says about a message when it takes every line that starts like a boundary for one, as
 * Dovecot does. The longest boundary that fits wins, and two dashes behind it close the part.
 */
export const divideByPrefix = (source: Buffer): BuiltMimeMessage => {
  const sections = new Map<string, Buffer>([["", source]]);
  const lineEnd = (at: number): number => {
    const newline = source.indexOf("\n", at);
    return newline < 0 ? source.length : newline + 1;
  };
  /** The next boundary line from `at` on, and where the content before it ends. */
  const nextBoundary = (at: number, open: string[]): { boundary: string; closes: boolean; content: number; after: number } | null => {
    for (let start = at; start < source.length; start = lineEnd(start)) {
      const line = source.toString("latin1", start, lineEnd(start));
      const boundary = open.filter((name) => line.startsWith(`--${name}`)).sort((left, right) => right.length - left.length)[0];
      if (boundary !== undefined)
        return {
          boundary,
          closes: line.startsWith(`--${boundary}--`),
          content: Math.max(at, start - 2),
          after: lineEnd(start),
        };
    }
    return null;
  };
  type Next = ReturnType<typeof nextBoundary>;
  const read = (at: number, path: number[], open: string[]): { structure: Record<string, unknown>; next: Next } => {
    let body = at;
    while (body < source.length && !/^\r?\n$/.test(source.toString("latin1", body, lineEnd(body))) && !nextInHeader(body, open))
      body = lineEnd(body);
    const isBlank = /^\r?\n$/.test(source.toString("latin1", body, lineEnd(body)));
    if (isBlank) body = lineEnd(body);
    const header = source.toString("latin1", at, body);
    const field = (name: string): string => new RegExp(`^${name}: *([^\\r\\n]*)`, "im").exec(header)?.[1] ?? "";
    const parameter = (value: string, name: string): string | undefined => new RegExp(`; ${name}="([^"]*)"`).exec(value)?.[1];
    const type = field("Content-Type");
    const disposition = field("Content-Disposition");
    const boundary = parameter(type, "boundary");
    const charset = parameter(type, "charset");
    const filename = parameter(disposition, "filename");
    const structure: Record<string, unknown> = {
      ...(path.length > 0 ? { part: path.join(".") } : {}),
      type: type.split(";")[0] || "text/plain",
      parameters: { ...(boundary ? { boundary } : {}), ...(charset ? { charset } : {}) },
      ...(disposition ? { disposition: disposition.split(";")[0] } : {}),
      ...(filename ? { dispositionParameters: { filename } } : {}),
    };
    sections.set(path.length > 0 ? `${path.join(".")}.MIME` : "HEADER", source.subarray(at, body));
    let next = nextBoundary(body, boundary ? [...open, boundary] : open);
    if (!boundary) {
      const content = source.subarray(body, next?.content ?? source.length);
      sections.set(path.length > 0 ? path.join(".") : "TEXT", content);
      return { structure: { ...structure, encoding: field("Content-Transfer-Encoding") || "7bit", size: content.length }, next };
    }
    const childNodes: Record<string, unknown>[] = [];
    while (next?.boundary === boundary && !next.closes) {
      const child = read(next.after, [...path, childNodes.length + 1], [...open, boundary]);
      childNodes.push(child.structure);
      next = child.next;
    }
    if (next?.boundary === boundary) next = nextBoundary(next.after, open);
    sections.set(path.length > 0 ? path.join(".") : "TEXT", source.subarray(body, next?.content ?? source.length));
    return { structure: { ...structure, childNodes }, next };
  };
  /** A boundary line ends a header, too. */
  const nextInHeader = (at: number, open: string[]): boolean =>
    open.some((name) => source.toString("latin1", at, lineEnd(at)).startsWith(`--${name}`));
  return { source, structure: read(0, [], []).structure, section: (key) => sections.get(key) };
};
