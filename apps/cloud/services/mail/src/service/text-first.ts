/**
 * The text of a large message before its attachments.
 *
 * A mail server names the parts of a message. Mail fetches the headers of every part and the content
 * of the parts that hold text, and builds a copy of the message whose attachments are empty. The
 * parser that reads whole messages reads this copy too, so the first text, the names of the
 * attachments and their part paths are what the whole message gives later.
 */

/** A message up to this size is fetched whole; a larger one shows its text first. */
export const LARGE_MESSAGE_BYTES = 1024 * 1024;
/** The most text, in bytes as sent, that is fetched ahead of the attachments. */
export const FIRST_TEXT_BYTES = 1024 * 1024;
const PART_HEADER_BYTES = 64 * 1024;
const ROOT_HEADER_BYTES = 256 * 1024;
const MAX_NODES = 200;
const MAX_DEPTH = 20;

export type MessagePartRequest = {
  /** `HEADER`, `<part>.MIME` or `<part>`, as in an IMAP body section. */
  key: string;
  maxBytes: number;
  /** The announced size, when the part must be complete. */
  sizeBytes?: number;
};

export type FirstTextPlan = {
  requests: MessagePartRequest[];
  textBytes: number;
  /** The part path of each attachment, in the order of the message, with its size as sent and its encoding. */
  attachments: { partPath: string | null; sizeBytes: number; encoding: string }[];
  root: PlanNode;
};

type PlanNode = { path: string | null; children: PlanNode[]; text: boolean; boundary: string | null };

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
export const planFirstText = (structure: unknown): FirstTextPlan | null => {
  if (!isNode(structure) || !lower(structure.type)) return null;
  const requests: MessagePartRequest[] = [{ key: "HEADER", maxBytes: ROOT_HEADER_BYTES }];
  const attachments: FirstTextPlan["attachments"] = [];
  let textBytes = 0;
  let nodes = 0;
  const visit = (node: Record<string, unknown>, depth: number): PlanNode | null => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return null;
    const root = depth === 0;
    const path = root ? null : typeof node.part === "string" && /^\d+(?:\.\d+)*$/.test(node.part) ? node.part : null;
    if (!root && path === null) return null;
    if (path) requests.push({ key: `${path}.MIME`, maxBytes: PART_HEADER_BYTES });
    const type = lower(node.type);
    const disposition = lower(node.disposition);
    if (type.startsWith("multipart/")) {
      const children = childrenOf(node);
      const boundary = isNode(node.parameters) && typeof node.parameters.boundary === "string" ? node.parameters.boundary : "";
      // A boundary with other characters has more than one reading.
      if (children.length === 0 || !/^[\x21-\x7e](?:[\x20-\x7e]{0,68}[\x21-\x7e])?$/.test(boundary)) return null;
      const planned: PlanNode[] = [];
      for (const child of children) {
        const next = visit(child, depth + 1);
        if (!next) return null;
        planned.push(next);
      }
      return { path, children: planned, text: false, boundary };
    }
    // The parser opens a forwarded message that is shown in place. Its own attachments would have
    // part paths that this plan does not know.
    if (type === "message/rfc822" && disposition === "inline" && IDENTITY_ENCODINGS.has(lower(node.encoding))) return null;
    if (isTextLeaf(type, disposition)) {
      const size = sizeOf(node);
      // A message that consists of one large text has nothing to show earlier.
      if (root || size === null || !path) return null;
      textBytes += size;
      if (textBytes > FIRST_TEXT_BYTES) return null;
      requests.push({ key: path, maxBytes: size, sizeBytes: size });
      return { path, children: [], text: true, boundary: null };
    }
    attachments.push({ partPath: path, sizeBytes: sizeOf(node) ?? 0, encoding: lower(node.encoding) });
    return { path, children: [], text: false, boundary: null };
  };
  const root = visit(structure, 0);
  return root && attachments.length > 0 ? { requests, textBytes, attachments, root } : null;
};

const CRLF = Buffer.from("\r\n");

const headerBlock = (bytes: Buffer): Buffer => {
  const text = bytes.toString("latin1");
  if (text.trim() === "") return CRLF;
  if (/\r?\n\r?\n$/.test(text)) return bytes;
  return Buffer.concat([bytes, /\n$/.test(text) ? CRLF : Buffer.from("\r\n\r\n")]);
};

/** The message with its real headers and text and with empty attachments, or null when a part is missing. */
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
  return write(plan.root) ? Buffer.concat(chunks) : null;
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
