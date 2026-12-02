import {
  CAPABILITY_MAX_RESULT_BYTES,
  CAPABILITY_MAX_REVIEW_BYTES,
  CAPABILITY_MAX_REVIEW_CONTENT_BYTES,
} from "../contracts/capability-limits";
import { codeOwnPath } from "../contracts/code-routes";
import { blockDataAtPath } from "./bind";
import { assertBlockData, assertNoDroppedBlockKeys } from "./data";
import { checkExplorer } from "./explorer";
import { checkFormFields } from "./forms";
import { withoutForeignReferenceTitles } from "./references";
import {
  BLOCK_LIMITS,
  type Block,
  BlockPathSchema,
  BlockReferenceSchema,
  BlockSchema,
  blockDataColor,
  blockIcon,
  blockLabel,
  blockShort,
} from "./schema";

export type BlockHost = "page" | "result" | "review" | "preview" | "widget";
/** Tile budgets: one 172 px board row holds three content rows; two rows and their gap hold eight. */
export const WIDGET_BLOCK_LIMITS = {
  small: { nodes: 6, rows: 3, columns: 2, formFields: 2 },
  medium: { nodes: 8, rows: 3, columns: 4, formFields: 3 },
  large: { nodes: 16, rows: 8, columns: 6, formFields: 6 },
} as const;
export type BlockContext = {
  appId: string;
  appPrefixes: readonly string[];
  codeId?: string;
  /** Required when validating a dashboard tile. */
  widgetSize?: keyof typeof WIDGET_BLOCK_LIMITS;
  /** Complete result or review when checking its envelope budget. */
  envelope?: unknown;
};

/** Decode one segment once; never let URL normalization conceal a different route. */
export function blockPathname(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(path)) throw new Error("blocks_foreign_path");
  const pathname = path.split(/[?#]/, 1)[0]!;
  const segments = pathname.split("/").map((segment) => {
    const decoded = decodeURIComponent(segment);
    if (decoded === "." || decoded === ".." || /[\\/%\u0000-\u0020\u007f]/.test(decoded)) throw new Error("blocks_foreign_path");
    return decoded;
  });
  if (segments.slice(1, -1).some((segment) => !segment)) throw new Error("blocks_foreign_path");
  return segments.join("/");
}
const inApp = (path: string, ctx: BlockContext): boolean =>
  ctx.appPrefixes.some((prefix) => {
    const base = blockPathname(prefix).replace(/\/$/, "");
    return base !== "" && (path === base || path.startsWith(`${base}/`));
  });
export function validateBlockLink(href: string, host: BlockHost, ctx: BlockContext): void {
  if (host === "page") {
    codeOwnPath(ctx.codeId ?? ctx.appId, href);
    return;
  }
  if ((host === "result" || host === "widget") && href.startsWith("https://")) {
    if (/[\\\u0000-\u0020\u007f]/.test(href)) throw new Error("blocks_foreign_path");
    const url = new URL(href);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error("blocks_foreign_path");
    // Inspect the original path before URL removes dot segments.
    const pathname = /^https:\/\/[^/?#]*(\/[^?#]*)?/.exec(href)?.[1] ?? "/";
    blockPathname(pathname);
    return;
  }
  const pathname = blockPathname(href);
  if (host !== "result" && host !== "widget") return;
  if (!inApp(pathname, ctx) && !/^\/open\/[a-z][a-z0-9-]*\.[a-z][a-z0-9._-]*\/~[^/]+$/.test(pathname))
    throw new Error("blocks_foreign_path");
}
export function validateBlockImage(src: string, ctx: BlockContext): void {
  const pathname = blockPathname(src);
  // Images use the responding app's authorized same-origin routes, which check the reader on every request, as
  // Files v2's /api/filesv2/entries/<ref>/image does. /open/<type>/~<id> is a resource navigation redirect, not file
  // bytes. Never turn a resource ref or a lease into an image URL that works without the reader's session.
  if (!inApp(pathname, ctx)) throw new Error("blocks_foreign_image");
}
const uniqueFields = (fields: { name: string }[]) => {
  if (new Set(fields.map((field) => field.name)).size !== fields.length) throw new Error("blocks_duplicate_field");
};
const mapped = (item: unknown, path: string[], required = false): unknown => {
  BlockPathSchema.parse(path);
  const value = blockDataAtPath(item, path);
  if (required && (typeof value !== "string" || !value.trim())) throw new Error("blocks_mapping");
  return value;
};

const LIST_STATES = new Set(["past", "current"]);
const LIST_PEOPLE = 8;
/** A row's or a place's link stays in Cloud: it has no room to name another host, as a `Link` block does. */
function validateCloudLink(href: string, host: BlockHost, ctx: BlockContext): void {
  if (href.startsWith("https://")) throw new Error("blocks_foreign_path");
  validateBlockLink(href, host, ctx);
}
/** Each row's mapped values have the shape the renderer draws; links follow the host's rules. */
function checkList(node: Extract<Block, { kind: "List" }>, host: BlockHost, ctx: BlockContext): void {
  const optional = (value: unknown, ok: (value: unknown) => boolean) => {
    if (value !== undefined && value !== null && !ok(value)) throw new Error("blocks_mapping");
  };
  // Each line of a row is as long as a label (200) and its time as short as a figure (24): a row has one line to hold it.
  const text = (value: unknown) => blockLabel.safeParse(value).success;
  const short = (value: unknown) => blockShort.safeParse(value).success;
  const link = (value: unknown) => {
    if (typeof value !== "string") return false;
    validateCloudLink(value, host, ctx);
    return true;
  };
  const row = node.row;
  for (const item of node.items) {
    mapped(item, row.id, true);
    if (!blockLabel.safeParse(mapped(item, row.title, true)).success) throw new Error("blocks_mapping");
    for (const path of [row.subtitle, row.meta, row.person]) if (path) optional(mapped(item, path), text);
    if (row.time) optional(mapped(item, row.time), short);
    if (row.icon) optional(mapped(item, row.icon), (value) => blockIcon.safeParse(value).success);
    if (row.color) optional(mapped(item, row.color), (value) => blockDataColor.safeParse(value).success);
    if (row.state) optional(mapped(item, row.state), (value) => typeof value === "string" && LIST_STATES.has(value));
    if (row.people)
      optional(
        mapped(item, row.people),
        (value) =>
          Array.isArray(value) &&
          value.length <= LIST_PEOPLE &&
          value.every((name) => typeof name === "string" && blockLabel.safeParse(name).success && name.trim() !== ""),
      );
    if (row.units) {
      const value = mapped(item, row.units);
      const places = (() => {
        const filled = blockDataAtPath(value, ["filled"]);
        const total = blockDataAtPath(value, ["total"]);
        return (
          typeof filled === "number" &&
          typeof total === "number" &&
          Number.isInteger(filled) &&
          Number.isInteger(total) &&
          filled >= 0 &&
          total >= 1 &&
          total <= 24 &&
          filled <= total
        );
      })();
      // a list of filled places has places in every row
      if (!places) throw new Error("blocks_mapping");
    }
    if (row.href) optional(mapped(item, row.href), link);
    if (row.action) optional(mapped(item, row.action.href), link);
  }
}

/** Every rule of an explorer its shape cannot state: column references, distinct values, marks and axes. */
function checkExplorerBlock(node: Extract<Block, { kind: "Explorer" }>): void {
  const issues: { path: (string | number)[]; message: string }[] = [];
  checkExplorer(node, { addIssue: ({ path, message }) => issues.push({ path, message }), issues });
  // Each broken rule with its place, so Gustav and an app's tests can fix the view.
  if (issues.length) throw new Error("blocks_explorer", { cause: issues });
}

/** Pure host validation of an already bound tree. Transport owners separately cap the complete envelope. */
export function validateBlocks(value: unknown, host: BlockHost, ctx: BlockContext): Block[] {
  if (host === "widget" && (!ctx.widgetSize || !Object.hasOwn(WIDGET_BLOCK_LIMITS, ctx.widgetSize))) throw new Error("blocks_host");
  const widgetLimits = host === "widget" && ctx.widgetSize ? WIDGET_BLOCK_LIMITS[ctx.widgetSize] : undefined;
  const nodeLimit = widgetLimits?.nodes ?? BLOCK_LIMITS.nodes;
  const formFieldLimit = widgetLimits?.formFields ?? BLOCK_LIMITS.fields;
  const maxBytes =
    host === "page" ? BLOCK_LIMITS.bytes : host === "review" ? CAPABILITY_MAX_REVIEW_CONTENT_BYTES : CAPABILITY_MAX_RESULT_BYTES;
  assertBlockData(value, maxBytes);
  if (ctx.envelope !== undefined) {
    if (host === "review") {
      // First guard the complete object so metadata extraction cannot invoke a getter.
      assertBlockData(ctx.envelope, CAPABILITY_MAX_REVIEW_CONTENT_BYTES + CAPABILITY_MAX_REVIEW_BYTES + 11);
      if (!ctx.envelope || typeof ctx.envelope !== "object" || Array.isArray(ctx.envelope)) throw new Error("blocks_envelope");
      const metadata = Object.fromEntries(Object.entries(ctx.envelope).filter(([key]) => key !== "view"));
      assertBlockData(metadata, CAPABILITY_MAX_REVIEW_BYTES);
      const view = blockDataAtPath(ctx.envelope, ["view"]);
      if (view !== undefined) assertBlockData(view, maxBytes);
    } else assertBlockData(ctx.envelope, maxBytes);
  }

  if (!Array.isArray(value)) throw new Error("blocks_tree");
  // Walk the raw, data-only tree before Zod parses it. Reject excess forms/fields before any semantic work.
  let rawNodes = 0,
    rawRows = 0,
    rawForms = 0,
    rawFields = 0;
  const preflight = (entries: unknown[], depth: number): void => {
    for (const entry of entries) {
      if (++rawNodes > nodeLimit || depth > BLOCK_LIMITS.depth) throw new Error("blocks_limit");
      const kind = blockDataAtPath(entry, ["kind"]);
      if (widgetLimits) {
        const rows =
          kind === "Table"
            ? blockDataAtPath(entry, ["rows"])
            : kind === "Cards" || kind === "List"
              ? blockDataAtPath(entry, ["items"])
              : undefined;
        if (Array.isArray(rows)) rawRows += rows.length;
        const columns = kind === "Table" ? blockDataAtPath(entry, ["columns"]) : undefined;
        if (rawRows > widgetLimits.rows || (Array.isArray(columns) && columns.length > widgetLimits.columns))
          throw new Error("blocks_limit");
      }
      if (kind === "Form" && entry && typeof entry === "object" && Object.hasOwn(entry, "then")) {
        if ((host !== "result" && host !== "preview" && host !== "widget") || ++rawForms > 1) throw new Error("blocks_host");
        const fields = blockDataAtPath(entry, ["fields"]);
        if (Array.isArray(fields)) rawFields += fields.length;
        if (rawFields > formFieldLimit) throw new Error("blocks_limit");
      }
      if (kind === "Section") {
        const children = blockDataAtPath(entry, ["children"]);
        if (Array.isArray(children)) preflight(children, depth + 1);
      }
    }
  };
  preflight(value, 1);
  const blocks = value.map((node) => BlockSchema.parse(node));
  assertNoDroppedBlockKeys(value, blocks);
  let nodes = 0,
    choices = 0,
    forms = 0,
    drafts = 0;
  const ids = new Set<string>();
  const selectors: string[] = [];
  const check = (node: Block, depth: number): void => {
    if (++nodes > nodeLimit || depth > BLOCK_LIMITS.depth) throw new Error("blocks_limit");
    if (node.kind === "Section") node.children.forEach((child) => check(child, depth + 1));
    // The widget kinds belong to results and search previews; Code pages and approvals take other blocks.
    if ((host === "page" || host === "review") && ["Timeline", "List", "Figure", "Ticks", "Status", "Links"].includes(node.kind))
      throw new Error("blocks_host");
    if (node.kind === "Links") node.items.forEach((item) => validateCloudLink(item.href, host, ctx));
    if (node.kind === "List") checkList(node, host, ctx);
    if (node.kind === "Explorer") {
      // Code pages draw their own panels; an explorer is a view of a result, an approval or a search preview.
      if (host === "page") throw new Error("blocks_host");
      checkExplorerBlock(node);
    }
    if (node.kind === "Form" && "then" in node) {
      if ((host !== "result" && host !== "preview" && host !== "widget") || ++forms > 1) throw new Error("blocks_host");
      const kind = "query" in node.then ? "query" : "action";
      const identity = "query" in node.then ? node.then.query : node.then.action;
      if (!identity.startsWith(`${ctx.appId}.${kind}.`)) throw new Error("blocks_then_capability");
      checkFormFields(node);
    } else if (node.kind === "Form" || node.kind === "Button") {
      if (host !== "page") throw new Error("blocks_host");
      codeOwnPath(ctx.codeId ?? ctx.appId, node.action);
      if (node.kind === "Form") uniqueFields(node.fields);
    }
    if (node.kind === "Link") validateBlockLink(node.href, host, ctx);
    if (node.kind === "Image") validateBlockImage(node.src, ctx);
    if (node.kind === "Chart" && (node.description ? node.title !== undefined : node.title === undefined || node.empty === undefined))
      throw new Error("blocks_chart");
    if (node.kind === "Draft") {
      if (host !== "review" || ++drafts > 1) throw new Error("blocks_host");
      uniqueFields(node.fields);
    }
    if (node.kind === "Choice") {
      if (host !== "result" || ++choices > 1) throw new Error("blocks_host");
      ids.add(node.id);
      const optionIds = new Set<string>();
      for (const option of node.options) {
        const id = mapped(option, node.option.id, true);
        if (typeof id !== "string") throw new Error("blocks_mapping");
        if (optionIds.has(id)) throw new Error("blocks_duplicate_option");
        optionIds.add(id);
        mapped(option, node.option.title, true);
        if (node.option.subtitle) mapped(option, node.option.subtitle, true);
      }
      if (node.then) {
        const prefix = `${ctx.appId}.query.`;
        if (!node.then.query.startsWith(prefix) || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(node.then.query.slice(prefix.length)))
          throw new Error("blocks_then_query");
      }
    }
    if (node.kind === "Table") {
      if (host === "page") {
        if (node.columns.some((column) => column.path !== undefined) || node.rowId || node.rowHref) throw new Error("blocks_host");
        const columns = new Set(node.columns.map((column) => column.key));
        if (
          columns.size !== node.columns.length ||
          node.rows.some((row) => !row || typeof row !== "object" || Object.keys(row).some((key) => !columns.has(key)))
        )
          throw new Error("blocks_table_columns");
      } else if (node.columns.some((column) => !column.path)) throw new Error("blocks_table_columns");
      const cells = (row: unknown) => {
        for (const column of node.columns) {
          const cell = mapped(row, column.path ?? [column.key!]);
          if (cell === undefined || cell === null) continue;
          // A reference column holds Cloud objects and nothing else; its title is only a name, never access.
          if (column.type === "ref") {
            if (!BlockReferenceSchema.safeParse(cell).success) throw new Error("blocks_table_cell");
            continue;
          }
          // A cell is one plain value or a list of them, such as the options of a multiple choice field.
          const plain = (value: unknown) => ["string", "number", "boolean"].includes(typeof value);
          if (!plain(cell) && !(Array.isArray(cell) && cell.every(plain))) throw new Error("blocks_table_cell");
        }
      };
      if (node.footer !== undefined) {
        if (host === "page") throw new Error("blocks_host");
        // The sum row has a cell only where a column reads one: every key starts some column's path.
        const named = new Set(node.columns.map((column) => (column.path ?? [column.key!])[0]));
        if (Object.keys(node.footer).some((key) => !named.has(key))) throw new Error("blocks_table_footer");
        cells(node.footer);
      }
      for (const row of node.rows) {
        cells(row);
        if (node.rowId) mapped(row, node.rowId, true);
        if (node.rowHref) {
          const href = mapped(row, node.rowHref);
          if (href !== undefined && href !== null) {
            if (typeof href !== "string") throw new Error("blocks_mapping");
            validateBlockLink(href, host, ctx);
          }
        }
      }
    }
    if (node.kind === "Cards") {
      for (const item of node.items) {
        mapped(item, node.card.id, true);
        mapped(item, node.card.title, true);
        for (const key of ["subtitle", "imageAlt", "rating", "price"] as const)
          if (node.card[key]) {
            const value = mapped(item, node.card[key]);
            if (value !== undefined && value !== null && typeof value !== "string" && typeof value !== "number")
              throw new Error("blocks_mapping");
          }
        if (node.card.badges) {
          const badges = mapped(item, node.card.badges);
          if (
            badges !== undefined &&
            (!Array.isArray(badges) || badges.length > BLOCK_LIMITS.rows || badges.some((badge) => typeof badge !== "string"))
          )
            throw new Error("blocks_mapping");
        }
        for (const fact of node.card.facts ?? []) {
          const value = mapped(item, fact.value);
          if (value !== undefined && value !== null && !["string", "number", "boolean"].includes(typeof value))
            throw new Error("blocks_mapping");
        }
        for (const key of ["image", "href"] as const)
          if (node.card[key]) {
            const target = mapped(item, node.card[key]);
            if (target === undefined || target === null) continue;
            if (typeof target !== "string") throw new Error("blocks_mapping");
            if (key === "image") validateBlockImage(target, ctx);
            else validateBlockLink(target, host, ctx);
          }
      }
      if (node.choose) {
        if (host !== "result") throw new Error("blocks_host");
        selectors.push(node.choose);
      }
    }
  };
  blocks.forEach((node) => check(node, 1));
  if (selectors.some((id) => !ids.has(id))) throw new Error("blocks_choice_target");
  if (drafts) {
    assertBlockData(value, CAPABILITY_MAX_RESULT_BYTES);
    if (ctx.envelope !== undefined) {
      const view = blockDataAtPath(ctx.envelope, ["view"]);
      if (view !== undefined) assertBlockData(view, CAPABILITY_MAX_RESULT_BYTES);
    }
  }
  // An app names only its own objects; another app's object waits for the reader's own name (./references.ts).
  return withoutForeignReferenceTitles(blocks, ctx.appId);
}
