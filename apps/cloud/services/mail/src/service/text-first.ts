/**
 * The text of a large message before its attachments.
 *
 * A mail server names the parts of a message and their sizes. With them, Mail fetches the message as
 * it was sent, but leaves out the content of its large files. The parser that reads whole messages
 * reads this copy too, so the first text, the names of the attachments and their part paths are what
 * the whole message gives later.
 *
 * The list of the server only says where to read. A server can divide a message differently than the
 * parser: some take a line of the text that only starts like a boundary for one, and some count a
 * part where the parser sees none. So Mail reads everything except what lies within a large file
 * according to the list. Every boundary line there must be the one that the list says, up to the end
 * of the message, and the parser must find the same attachments.
 */

/** A message up to this size is fetched whole; a larger one shows its text first. */
export const LARGE_MESSAGE_BYTES = 1024 * 1024;
/** The most text, in bytes as sent, that is fetched ahead of the attachments. */
export const FIRST_TEXT_BYTES = 1024 * 1024;
/** A file up to this size is read along with the text around it, which is quicker than to skip it. */
const SMALL_FILE_BYTES = 64 * 1024;
/** The most that all these files may add. */
const SMALL_FILES_BYTES = 1024 * 1024;
/** Each large file but the last costs one more command, so a message with more of them is loaded whole. */
const MAX_LARGE_FILES = 20;
/** Room for the header, the boundary line and the blank lines around one part, and around the message. */
const PART_FRAME_BYTES = 1024;
const MESSAGE_FRAME_BYTES = 4 * 1024;
/** Some servers announce inexact sizes, so Mail starts to read this far before the end of a large file. */
const SIZE_ERROR_BYTES = 4 * 1024;
const MAX_NODES = 200;
const MAX_DEPTH = 20;

/** A piece of the message that is read as it was sent, up to a file that is left out or to the end. */
type Stretch = {
  /** Its boundary lines, in order. */
  lines: string[];
  maxBytes: number;
  /** The announced size of the file whose content follows and is left out; null at the end of the message. */
  leftOutBytes: number | null;
};

export type FirstTextPlan = {
  /** At least two: the first one ends at the first file that is left out, the last one with the message. */
  stretches: Stretch[];
  /** The first byte of the last stretch. It lies well within the file before it. */
  endStart: number;
  boundaries: string[];
  /** The most that is fetched. */
  maxBytes: number;
  /** The part path of each attachment, in the order of the message, with its size as sent and its encoding. */
  attachments: { partPath: string | null; sizeBytes: number; encoding: string }[];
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

/** The small files, which are read along. The last file is left out if no other one is. */
const filesToRead = (structure: Record<string, unknown>): Set<Record<string, unknown>> => {
  const files: Record<string, unknown>[] = [];
  const pending = [structure];
  for (let node = pending.pop(); node && files.length <= MAX_NODES; node = pending.pop()) {
    const children = lower(node.type).startsWith("multipart/") ? childrenOf(node) : [];
    if (children.length > 0) pending.push(...children.toReversed());
    else if (!isTextLeaf(lower(node.type), lower(node.disposition))) files.push(node);
  }
  let bytes = 0;
  const small = files.filter((file) => {
    const size = sizeOf(file) ?? 0;
    if (size > SMALL_FILE_BYTES || bytes + size > SMALL_FILES_BYTES) return false;
    bytes += size;
    return true;
  });
  return new Set(small.length === files.length ? small.slice(0, -1) : small);
};

/**
 * What to fetch so that the text of this message can be shown before its attachments, or null when
 * its parts do not say so safely. Such a message is loaded as a whole. A message without a stored
 * structure is one of them.
 */
export const planFirstText = (structure: unknown, messageBytes: number): FirstTextPlan | null => {
  if (!isNode(structure) || !lower(structure.type)) return null;
  const smallFiles = filesToRead(structure);
  const attachments: FirstTextPlan["attachments"] = [];
  const boundaries = new Set<string>();
  let stretch: Stretch = { lines: [], maxBytes: MESSAGE_FRAME_BYTES, leftOutBytes: null };
  const stretches = [stretch];
  let textBytes = 0;
  let nodes = 0;
  const visit = (node: Record<string, unknown>, depth: number): boolean => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return false;
    const root = depth === 0;
    const path = root ? null : typeof node.part === "string" && /^\d+(?:\.\d+)*$/.test(node.part) ? node.part : null;
    if (!root && path === null) return false;
    const type = lower(node.type);
    const disposition = lower(node.disposition);
    const encoding = lower(node.encoding);
    stretch.maxBytes += PART_FRAME_BYTES;
    if (type.startsWith("multipart/")) {
      const children = childrenOf(node);
      const boundary = isNode(node.parameters) && typeof node.parameters.boundary === "string" ? node.parameters.boundary : "";
      // A boundary with other characters has more than one reading.
      if (children.length === 0 || !/^[\x21-\x7e](?:[\x20-\x7e]{0,68}[\x21-\x7e])?$/.test(boundary)) return false;
      // Two parts with the same boundary line have more than one reading, too.
      if (boundaries.has(boundary) || boundaries.has(`${boundary}--`) || boundaries.has(boundary.replace(/--$/, ""))) return false;
      boundaries.add(boundary);
      for (const child of children) {
        stretch.lines.push(`--${boundary}`);
        if (!visit(child, depth + 1)) return false;
      }
      stretch.lines.push(`--${boundary}--`);
      return true;
    }
    // The parser opens a forwarded message that is shown in place. Its own attachments would have
    // part paths that this plan does not know.
    if (type === "message/rfc822" && disposition === "inline" && IDENTITY_ENCODINGS.has(encoding)) return false;
    if (isTextLeaf(type, disposition)) {
      const size = sizeOf(node);
      // A message that consists of one large text has nothing to show earlier.
      if (root || size === null) return false;
      textBytes += size;
      stretch.maxBytes += size;
      return textBytes <= FIRST_TEXT_BYTES;
    }
    const sizeBytes = sizeOf(node) ?? 0;
    attachments.push({ partPath: path, sizeBytes, encoding });
    if (smallFiles.has(node)) {
      stretch.maxBytes += sizeBytes;
      return true;
    }
    stretch.leftOutBytes = sizeBytes;
    stretch = { lines: [], maxBytes: SIZE_ERROR_BYTES + MESSAGE_FRAME_BYTES, leftOutBytes: null };
    stretches.push(stretch);
    return true;
  };
  if (!visit(structure, 0) || attachments.length === 0 || stretches.length > MAX_LARGE_FILES + 1) return null;
  const maxBytes = stretches.reduce((bytes, next) => bytes + next.maxBytes, 0);
  return { stretches, endStart: Math.max(0, messageBytes - stretch.maxBytes), boundaries: [...boundaries], maxBytes, attachments };
};

type BoundaryLine = { line: string; start: number; end: number };

/**
 * The boundary lines in these bytes of the message, or null when a line only starts like one. Such a
 * line belongs to the content, and servers disagree about it.
 */
const boundaryLines = (
  bytes: Buffer,
  boundaries: readonly string[],
  { startsLine, endsMessage }: { startsLine: boolean; endsMessage: boolean },
): BoundaryLine[] | null => {
  const lines: BoundaryLine[] = [];
  let start = startsLine ? 0 : bytes.indexOf(0x0a) + 1;
  if (!startsLine && start === 0) return lines;
  while (start < bytes.length) {
    const newline = bytes.indexOf(0x0a, start);
    // The last line goes on behind these bytes.
    if (newline < 0 && !endsMessage) break;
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

/** Where the header that starts here ends, after its blank line, or null when these bytes do not show it. */
const headerEnd = (bytes: Buffer, start: number): number | null => {
  if (bytes.toString("latin1", start, start + 2) === "\r\n") return start + 2;
  const blank = bytes.indexOf("\r\n\r\n", start);
  return blank < 0 ? null : blank + 4;
};

/** The most to ask for at the end of the message. A full answer is not the end. */
export const endBytes = (plan: FirstTextPlan): number => (plan.stretches.at(-1)?.maxBytes ?? 0) + SIZE_ERROR_BYTES;

/**
 * Puts the message together as it was sent, without the content of its large files. `beginning` and
 * `end` come from one command (`MailConnector.fetchMessageEnds`), and `read` fetches what lies
 * between two large files, from `start` on.
 *
 * Returns null when the boundary lines are not the ones that the server announced: it divided the
 * message at another line, or a file does not end where it should. Every line counts, also those
 * after the last file, because a server that ends the message too early announces nothing behind it.
 */
export const readWithoutLargeFiles = async (
  plan: FirstTextPlan,
  { beginning, end }: { beginning: Buffer; end: Buffer },
  read: (start: number, maxBytes: number) => Promise<Buffer | null>,
): Promise<Buffer | null> => {
  const kept: Buffer[] = [];
  // Where the content of the file that was left out last starts, and where it ends by its announced size.
  let content = { start: 0, end: 0 };
  for (const [index, { lines, maxBytes, leftOutBytes }] of plan.stretches.entries()) {
    const last = leftOutBytes === null;
    // Files end a little earlier than some servers say.
    let start = index === 0 ? 0 : last ? plan.endStart : Math.max(content.start, content.end - SIZE_ERROR_BYTES);
    // Something that the server did not announce lies between.
    if (start > content.end) return null;
    let bytes = index === 0 ? beginning : last ? end : await read(start, maxBytes);
    if (!bytes || (last && bytes.length >= endBytes(plan))) return null;
    if (start < content.start) {
      bytes = bytes.subarray(content.start - start);
      start = content.start;
    }
    const found = boundaryLines(bytes, plan.boundaries, { startsLine: start === content.start, endsMessage: last });
    if (!found || lines.some((line, position) => found[position]?.line !== line)) return null;
    // The file before must end where the server said.
    if (index > 0 && found[0] && Math.abs(start + found[0].start - content.end) > SIZE_ERROR_BYTES) return null;
    // Nothing, or one line break, between two boundary lines: servers and parsers do not agree whether that is a part.
    if (found.some(({ line, end }, position) => !line.endsWith("--") && (found[position + 1]?.start ?? bytes.length) <= end + 2))
      return null;
    // The line break before a boundary belongs to the boundary.
    const from = index === 0 ? 0 : Math.max(0, (found[0]?.start ?? bytes.length) - 2);
    if (last) {
      if (found.length > lines.length) return null;
      kept.push(bytes.subarray(from));
      break;
    }
    const contentAt = headerEnd(bytes, found[lines.length - 1]?.end ?? 0);
    const next = found[lines.length];
    // A boundary line in the next file, as far as these bytes show it, ends that file earlier than the server said.
    if (contentAt === null || (next && next.start < contentAt + Math.max(0, leftOutBytes - SIZE_ERROR_BYTES))) return null;
    kept.push(bytes.subarray(from, contentAt));
    content = { start: start + contentAt, end: start + contentAt + leftOutBytes };
  }
  return Buffer.concat(kept);
};

/** Base64 lines hold 57 bytes in 78 characters. The whole message brings the exact size. */
export const firstAttachmentSize = ({ sizeBytes, encoding }: { sizeBytes: number; encoding: string }): number =>
  encoding === "base64" ? Math.floor((sizeBytes * 57) / 78) : sizeBytes;

/** Whether a file of `bytes` can be the one whose size was announced as `firstBytes` (`firstAttachmentSize`). */
export const isAnnouncedSize = ({ encoding, firstBytes, bytes }: { encoding: string; firstBytes: number; bytes: number }): boolean => {
  if (IDENTITY_ENCODINGS.has(encoding)) return bytes === firstBytes;
  // Lines of another length, or none at all, hold a little more or less.
  if (encoding === "base64") return Math.abs(bytes - firstBytes) <= 8 + firstBytes / 20;
  // Quoted-printable needs one to three characters for a byte.
  return bytes <= firstBytes;
};

/**
 * Whether the parser found the attachments that the server announced. If not, server and parser
 * read the message differently, and its text may be wrong, too.
 */
export const attachmentsMatchPlan = (plan: FirstTextPlan, partPaths: readonly string[]): boolean =>
  partPaths.length === plan.attachments.length &&
  plan.attachments.every(({ partPath }, index) => partPaths[index] === (partPath ?? `attachment-${index + 1}`));
