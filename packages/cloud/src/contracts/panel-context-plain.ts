import type { PanelContextMessage, PanelPageContext } from "./panel-context";

/**
 * The zod-free half of the panel context contract, for code on every page: islands, the provider runtime and the
 * slot markup must not pull the schema into their first load (shell and Mail first-load guards). The zod schema in
 * ./panel-context stays the contract; a parity test keeps the check below at least as strict.
 */
export const PANEL_CONTEXT_PARAM = "cloud_panel_context";
/** The detail and its containing view, e.g. a record and its table. The workspace is separate. */
export const PANEL_OPEN_LIMIT = 2;

/** Core is the platform's own surface. Every other provider asks once per app. */
export const panelProviderNeedsConsent = (appId: string): boolean => appId !== "core";

/**
 * Only application-owned same-origin paths. The context must already be valid: Layout and the slot controller build
 * it from validated parts. Null also removes a caller-supplied reserved parameter.
 */
export function withPanelContext(href: string, context: PanelPageContext | null): string {
  // The parsed result decides, not the raw text: a query may hold a raw backslash (browsers keep it), while
  // `/\\host` or `/\t/host` resolve to another origin and `/.//host` normalises to a protocol-relative path.
  const base = "https://panel.invalid";
  const url = href.startsWith("/") ? new URL(href, base) : null;
  if (!url || url.origin !== base || url.pathname.startsWith("//")) throw new Error("Expected a same-origin panel path");
  url.searchParams.delete(PANEL_CONTEXT_PARAM);
  if (context) url.searchParams.set(PANEL_CONTEXT_PARAM, JSON.stringify(context));
  return `${url.pathname}${url.search}${url.hash}`;
}

const APP_ID = /^[a-z][a-z0-9-]*$/;
const QUALIFIED_ID = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
// RFC 9562 versions 1 to 8 with the RFC variant; the shell always uses crypto.randomUUID().
const PAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Exact keys, including symbol and non-enumerable ones, like the other panel messages.
const exactKeys = (value: unknown, required: string[], optional: string[] = []): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => typeof key === "string" && (required.includes(key) || optional.includes(key)))
  );
};
const text = (value: unknown, min: number, max: number, pattern?: RegExp): value is string =>
  typeof value === "string" && value.length >= min && value.length <= max && (!pattern || pattern.test(value));

const resource = (ref: unknown): ref is { type: string; id: string } =>
  exactKeys(ref, ["type", "id"]) && text(ref.type, 3, 180, QUALIFIED_ID) && text(ref.id, 1, 512);

export function isPanelPageContext(value: unknown): value is PanelPageContext {
  if (!exactKeys(value, ["v", "seq", "pageId", "app"], ["scope", "open"])) return false;
  const { v, seq, pageId, app, scope, open } = value;
  return (
    v === 1 &&
    typeof seq === "number" &&
    Number.isSafeInteger(seq) &&
    seq >= 0 &&
    text(pageId, 36, 36, PAGE_ID) &&
    text(app, 1, 80, APP_ID) &&
    (scope === undefined || resource(scope)) &&
    (open === undefined ||
      (Array.isArray(open) &&
        open.length >= 1 &&
        open.length <= PANEL_OPEN_LIMIT &&
        Array.from(open).every(
          (ref, index) =>
            resource(ref) && ref.type.startsWith(`${app}.`) && (index === 0 || ref.type !== open[0].type || ref.id !== open[0].id),
        )))
  );
}

export function isPanelContextMessage(value: unknown): value is PanelContextMessage {
  return (
    exactKeys(value, ["type", "v", "context"]) &&
    value.type === "cloud.panel.context" &&
    value.v === 1 &&
    (value.context === null || isPanelPageContext(value.context))
  );
}
