/**
 * The text of a large message before its attachments.
 *
 * A mail server names the parts of a message. Mail fetches the headers of every part and the content
 * of the parts that hold text, and builds a copy of the message whose attachments are empty. The
 * parser that reads whole messages reads this copy too, so the first text, the names of the
 * attachments and their part paths are what the whole message gives later.
 *
 * The copy repeats the division of the server, and a server can divide a message wrongly: some take
 * a line of the text that only starts like a boundary for the end of the part. So Mail also reads
 * the message as it was sent, up to its first large attachment and after its last one, and compares
 * the boundary lines there. Texts between these two must add up to the bytes between those lines.
 */

/** A message up to this size is fetched whole; a larger one shows its text first. */
export const LARGE_MESSAGE_BYTES = 1024 * 1024;
/** The most text, in bytes as sent, that is fetched ahead of the attachments. */
export const FIRST_TEXT_BYTES = 1024 * 1024;
/** Attachments up to this size in total, such as an invitation, are read along with the text before them. */
const SMALL_FILES_BYTES = 64 * 1024;
const PART_HEADER_BYTES = 64 * 1024;
const ROOT_HEADER_BYTES = 256 * 1024;
/** Room for the header, the boundary lines and the blank lines around one part, and around the message. */
const PART_FRAME_BYTES = 1024;
const MESSAGE_FRAME_BYTES = 4 * 1024;
const MAX_NODES = 200;
const MAX_DEPTH = 20;

export type MessagePartRequest = {
  /** `HEADER`, `TEXT`, `<part>.MIME` or `<part>`, as in an IMAP body section, or empty for the message as sent. */
  key: string;
  /** The first byte to fetch. */
  start?: number;
  maxBytes: number;
  /** The section may go on after `maxBytes`. */
  beginning?: true;
  /** The announced size, when the part must be complete. */
  sizeBytes?: number;
};

export type FirstTextPlan = {
  requests: MessagePartRequest[];
  textBytes: number;
  /** The part path of each attachment, in the order of the message, with its size as sent and its encoding. */
  attachments: { partPath: string | null; sizeBytes: number; encoding: string }[];
  root: PlanNode;
  /** What stands in the message, in its order. */
  steps: PlanStep[];
  boundaries: string[];
  /** The steps of the first large and of the last attachment. */
  files: { first: number; last: number };
};

type PlanNode = { path: string | null; children: PlanNode[]; text: boolean; boundary: string | null; sizeBytes: number; encoding: string };
type PlanStep = { line: string } | { part: PlanNode };

/** The boundary lines of a message and the parts between them. */
const stepsOf = (node: PlanNode): PlanStep[] =>
  node.boundary === null
    ? []
    : [
        ...node.children.flatMap((child): PlanStep[] => [{ line: `--${node.boundary}` }, { part: child }, ...stepsOf(child)]),
        { line: `--${node.boundary}--` },
      ];
const isText = (step: PlanStep): boolean => "part" in step && step.part.text;
const isFile = (step: PlanStep): boolean => "part" in step && !step.part.text && step.part.boundary === null;
/** Base64 has no line that starts like a boundary. */
const isPlainFile = (step: PlanStep): boolean => isFile(step) && "part" in step && step.part.encoding !== "base64";
const windowBytes = (steps: PlanStep[]): number =>
  steps.reduce((bytes, step) => bytes + ("part" in step ? PART_FRAME_BYTES + step.part.sizeBytes : 0), MESSAGE_FRAME_BYTES);

/** The first attachment that is too large to be read along with the text before it, or else the last one. */
const firstLargeFile = (steps: PlanStep[]): number => {
  let bytes = 0;
  const index = steps.findIndex((step) => {
    if (isFile(step) && "part" in step) bytes += step.part.sizeBytes;
    return bytes > SMALL_FILES_BYTES;
  });
  return index < 0 ? steps.findLastIndex(isFile) : index;
};

const isNode = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const lower = (value: unknown): string => (typeof value === "string" ? value.trim().toLowerCase() : "");
const childrenOf = (node: Record<string, unknown>): Record<string, unknown>[] =>
  Array.isArray(node.childNodes) ? node.childNodes.filter(isNode) : [];
const sizeOf = (node: Record<string, unknown>): number | null =>
  typeof node.size === "number" && Number.isSafeInteger(node.size) && node.size >= 0 ? node.size : null;

const TEXT_TYPES = new Set(["text/plain", "text/html", "message/delivery-status"]);
const IDENTITY_ENCODINGS = new Set(["", "7bit", "8bit", "binary"]);

/** The parser reads a leaf as text exactly when it is one of these types and not marked as an attachment. */
const isTextLeaf = (type: string, disposition: string): boolean => TEXT_TYPES.has(type) && (disposition === "" || disposition === "inline");

/**
 * What to fetch so that the text of this message can be shown before its attachments, or null when
 * its parts do not say so safely. Such a message is loaded as a whole. A message without a stored
 * structure is one of them.
 */
export const planFirstText = (structure: unknown, messageBytes: number): FirstTextPlan | null => {
  if (!isNode(structure) || !lower(structure.type)) return null;
  const requests: MessagePartRequest[] = [{ key: "HEADER", maxBytes: ROOT_HEADER_BYTES }];
  const attachments: FirstTextPlan["attachments"] = [];
  let textBytes = 0;
  let nodes = 0;
  const boundaries = new Set<string>();
  const visit = (node: Record<string, unknown>, depth: number): PlanNode | null => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return null;
    const root = depth === 0;
    const path = root ? null : typeof node.part === "string" && /^\d+(?:\.\d+)*$/.test(node.part) ? node.part : null;
    if (!root && path === null) return null;
    if (path) requests.push({ key: `${path}.MIME`, maxBytes: PART_HEADER_BYTES });
    const type = lower(node.type);
    const disposition = lower(node.disposition);
    const encoding = lower(node.encoding);
    if (type.startsWith("multipart/")) {
      const children = childrenOf(node);
      const boundary = isNode(node.parameters) && typeof node.parameters.boundary === "string" ? node.parameters.boundary : "";
      // A boundary with other characters has more than one reading.
      if (children.length === 0 || !/^[\x21-\x7e](?:[\x20-\x7e]{0,68}[\x21-\x7e])?$/.test(boundary)) return null;
      // Two parts with the same boundary line have more than one reading, too.
      if (boundaries.has(boundary) || boundaries.has(`${boundary}--`) || boundaries.has(boundary.replace(/--$/, ""))) return null;
      boundaries.add(boundary);
      const planned: PlanNode[] = [];
      for (const child of children) {
        const next = visit(child, depth + 1);
        if (!next) return null;
        planned.push(next);
      }
      return { path, children: planned, text: false, boundary, sizeBytes: 0, encoding };
    }
    // The parser opens a forwarded message that is shown in place. Its own attachments would have
    // part paths that this plan does not know.
    if (type === "message/rfc822" && disposition === "inline" && IDENTITY_ENCODINGS.has(encoding)) return null;
    if (isTextLeaf(type, disposition)) {
      const size = sizeOf(node);
      // A message that consists of one large text has nothing to show earlier.
      if (root || size === null || !path) return null;
      textBytes += size;
      if (textBytes > FIRST_TEXT_BYTES) return null;
      requests.push({ key: path, maxBytes: size, sizeBytes: size });
      return { path, children: [], text: true, boundary: null, sizeBytes: size, encoding };
    }
    const sizeBytes = sizeOf(node) ?? 0;
    attachments.push({ partPath: path, sizeBytes, encoding });
    return { path, children: [], text: false, boundary: null, sizeBytes, encoding };
  };
  const root = visit(structure, 0);
  if (!root || attachments.length === 0) return null;
  const steps = stepsOf(root);
  const files = { first: firstLargeFile(steps), last: steps.findLastIndex(isFile) };
  // A message that is one attachment has no boundary that could be read wrongly.
  if (steps.length > 0) {
    requests.push({ key: "TEXT", maxBytes: windowBytes(steps.slice(0, files.first)), beginning: true });
    const after = steps.slice(files.last + 1);
    if (after.some(isText) || needsSizes(steps, files)) {
      const bytes = Math.min(messageBytes, windowBytes(after));
      requests.push({ key: "", start: messageBytes - bytes, maxBytes: bytes, sizeBytes: bytes });
    }
  }
  return { requests, textBytes, attachments, root, steps, boundaries: [...boundaries], files };
};

/** Whether something from the first large to the last attachment could be cut wrongly: a text, or a file that is not base64. */
const needsSizes = (steps: PlanStep[], files: FirstTextPlan["files"]): boolean =>
  steps.slice(files.first, files.last + 1).some((step) => isText(step) || isPlainFile(step));

const CRLF = Buffer.from("\r\n");

const headerBlock = (bytes: Buffer): Buffer => {
  const text = bytes.toString("latin1");
  if (text.trim() === "") return CRLF;
  if (/\r?\n\r?\n$/.test(text)) return bytes;
  return Buffer.concat([bytes, /\n$/.test(text) ? CRLF : Buffer.from("\r\n\r\n")]);
};

type BoundaryLine = { line: string; start: number; end: number };

/**
 * The boundary lines in these bytes of the message, or null when a line only starts like one. Such a
 * line belongs to the content, and servers disagree about it.
 */
const boundaryLines = (bytes: Buffer, boundaries: readonly string[], at: { start: boolean; end: boolean }): BoundaryLine[] | null => {
  const lines: BoundaryLine[] = [];
  let start = at.start ? 0 : bytes.indexOf(0x0a) + 1;
  if (!at.start && start === 0) return lines;
  while (start < bytes.length) {
    const newline = bytes.indexOf(0x0a, start);
    // The last line of a window goes on behind it.
    if (newline < 0 && !at.end) break;
    const end = newline < 0 ? bytes.length : newline + 1;
    if (bytes[start] === 0x2d && bytes[start + 1] === 0x2d) {
      const line = bytes.toString("latin1", start, end).replace(/\r?\n$/, "");
      if (boundaries.some((boundary) => line === `--${boundary}` || line === `--${boundary}--`)) lines.push({ line, start, end });
      else if (boundaries.some((boundary) => line.startsWith(`--${boundary}`))) return null;
    }
    start = end;
  }
  return lines;
};

/**
 * Whether the server divided the message at its real boundary lines. The lines before the first
 * large attachment and after the last one are compared as they stand in the message. What lies
 * between these two is not fetched, so the announced sizes must fill the space between those lines
 * exactly: a part that was cut at a wrong line always leaves bytes over. So does a nested part that
 * ends there with a blank line, and such a message is loaded as a whole, too.
 */
const isDividedAtItsBoundaries = (plan: FirstTextPlan, parts: ReadonlyMap<string, Buffer>): boolean => {
  const { steps, boundaries, files } = plan;
  if (steps.length === 0) return true;
  const expected = steps.flatMap((step) => ("line" in step ? [step.line] : []));
  const linesIn = (from: number, to: number): number => steps.slice(from, to).filter((step) => "line" in step).length;

  const beginning = parts.get("TEXT");
  const before = beginning && boundaryLines(beginning, boundaries, { start: true, end: false });
  const opening = linesIn(0, files.first);
  if (!before || before.length < opening || before.some(({ line }, index) => line !== expected[index])) return false;

  const ending = plan.requests.find((request) => request.key === "");
  if (!ending) return true;
  const end = parts.get("");
  const endStart = ending.start ?? 0;
  const after = end && boundaryLines(end, boundaries, { start: endStart === 0, end: true });
  const closing = linesIn(files.last + 1, steps.length);
  if (!after || after.length < closing || after.length > expected.length) return false;
  if (after.some(({ line }, index) => line !== expected[expected.length - after.length + index])) return false;
  if (!needsSizes(steps, files)) return true;

  let between = 0;
  for (const step of steps.slice(files.first, files.last + 1)) {
    if ("line" in step) between += step.line.length + CRLF.length;
    else {
      const header = parts.get(`${step.part.path}.MIME`);
      const leaf = step.part.boundary === null;
      // Without a blank line or without content, the line break before the next boundary belongs to
      // the header. Counting it twice could hide a line that is too long by as much.
      if (!header || !/(?:^|\n)\r?\n$/.test(header.toString("latin1")) || (leaf && step.part.sizeBytes === 0)) return false;
      between += header.length + (leaf ? step.part.sizeBytes + CRLF.length : 0);
    }
  }
  const header = parts.get("HEADER");
  const from = before[opening - 1];
  const to = after[after.length - closing];
  return header !== undefined && from !== undefined && to !== undefined && header.length + from.end + between === endStart + to.start;
};

/**
 * The message with its real headers and text and with empty attachments, or null when a part is
 * missing or the server may have cut one in the wrong place.
 */
export const assembleFirstText = (plan: FirstTextPlan, parts: ReadonlyMap<string, Buffer>): Buffer | null => {
  const chunks: Buffer[] = [];
  const write = (node: PlanNode): boolean => {
    const header = parts.get(node.path ? `${node.path}.MIME` : "HEADER");
    if (!header) return false;
    chunks.push(headerBlock(header));
    if (node.boundary !== null) {
      if (!header.includes(node.boundary)) return false;
      for (const child of node.children) {
        chunks.push(Buffer.from(`--${node.boundary}\r\n`));
        if (!write(child)) return false;
        chunks.push(CRLF);
      }
      chunks.push(Buffer.from(`--${node.boundary}--\r\n`));
      return true;
    }
    if (!node.text) return true;
    const content = node.path ? parts.get(node.path) : undefined;
    if (!content) return false;
    chunks.push(content);
    return true;
  };
  return isDividedAtItsBoundaries(plan, parts) && write(plan.root) ? Buffer.concat(chunks) : null;
};

/** Base64 lines hold 57 bytes in 78 characters. The whole message brings the exact size. */
export const firstAttachmentSize = ({ sizeBytes, encoding }: { sizeBytes: number; encoding: string }): number =>
  encoding === "base64" ? Math.floor((sizeBytes * 57) / 78) : sizeBytes;

/**
 * Whether the parser found the attachments that the server announced. If not, server and parser
 * read the message differently, and its text may be wrong, too.
 */
export const attachmentsMatchPlan = (plan: FirstTextPlan, partPaths: readonly string[]): boolean =>
  partPaths.length === plan.attachments.length &&
  plan.attachments.every(({ partPath }, index) => partPaths[index] === (partPath ?? `attachment-${index + 1}`));
