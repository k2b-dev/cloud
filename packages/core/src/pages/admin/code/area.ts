import type { CodeAdminCodeStatus } from "../../../code/admin";
import { CODE_POLICY_ROWS, type CodePolicyRow } from "../../../code/policy-contracts";

/** Sections of Administration › Code; each one is a row in the area column. */
export const CODE_AREA_SECTIONS = [
  "approvals",
  "code",
  "policy",
  "groups",
  "effective",
  "history",
  "cleanup",
  "databases",
  "limits",
  "runners",
] as const;
export type CodeAreaSection = (typeof CODE_AREA_SECTIONS)[number];
const STATUSES = ["active", "paused", "draft", "deleting", "waiting"] as const satisfies readonly CodeAdminCodeStatus[];

/** The selection the URL holds, so reload, back and links return to the same place. */
export type CodeAreaQuery = {
  sec?: CodeAreaSection;
  /** Version UUID in approvals, Code ID in code, group UUID in groups, person UUID in effective. */
  id?: string;
  /**
   * `decided` shows decided versions in the approvals list; `code` and `diff` are the tabs of one approval, whose
   * overview has no parameter.
   */
  tab?: "decided" | "code" | "diff" | "versions" | "runs";
  view?: "reports";
  /** A detail may open beside another list. Old links infer the list from the section and decision. */
  list?: "code" | "approvals" | "decided";
  selected?: string;
  /** A version of the Code detail, from the former source view; the detail points to that version's review. */
  version?: string;
  status?: CodeAdminCodeStatus;
  app?: string;
  q?: string;
  /** Opaque list cursor for the next page of approvals, all Code or cleanup. */
  after?: string;
};

export const CODE_AREA_PATH = "/admin/code";

export const codeAreaHref = (query: CodeAreaQuery): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const search = params.toString();
  return search ? `${CODE_AREA_PATH}?${search}` : CODE_AREA_PATH;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_ID = /^c_[a-z0-9]{4,16}$/;
const APP = /^[a-z][a-z0-9-]{0,79}$/;
const APPROVAL_AFTER = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|[0-9a-f-]{36}$/;
/** Title cursor bound: 200 title code units at most six JSON bytes each (escape or UTF-8), plus the ID, in base64url. */
const CODE_CURSOR_MAX = Math.ceil(((200 * 6 + 64) * 4) / 3);

export const parseCodeAreaQuery = (query: Record<string, string | undefined>): CodeAreaQuery => {
  const sec = CODE_AREA_SECTIONS.find((section) => section === query.sec);
  if (!sec) return {};
  const id = query.id ?? "";
  if (sec === "databases") return { sec, ...(CODE_ID.test(query.after ?? "") ? { after: query.after } : {}) };
  if (sec === "cleanup") return { sec, ...(query.after && UUID.test(query.after ?? "") ? { after: query.after } : {}) };
  if (sec === "code" || sec === "approvals") {
    const review = sec === "approvals";
    const detail = (review ? UUID : CODE_ID).test(id);
    const list = detail
      ? review
        ? query.list === "code"
          ? "code"
          : undefined
        : query.list === "approvals" || query.list === "decided"
          ? query.list
          : undefined
      : undefined;
    const codes = (list ?? sec) === "code";
    const status = codes ? STATUSES.find((value) => value === query.status) : undefined;
    const q = query.q?.trim().slice(0, 100);
    const after = query.after;
    const tab = review
      ? detail
        ? query.tab === "code" || query.tab === "diff"
          ? query.tab
          : undefined
        : query.tab === "decided"
          ? "decided"
          : undefined
      : detail && (query.tab === "versions" || query.tab === "runs")
        ? query.tab
        : undefined;
    return {
      sec,
      ...(detail ? { id } : {}),
      ...(list ? { list } : {}),
      ...(tab ? { tab } : {}),
      ...(detail && !review && UUID.test(query.version ?? "") ? { version: query.version } : {}),
      ...(detail && !review && UUID.test(query.selected ?? "") ? { selected: query.selected } : {}),
      ...(codes && query.view === "reports" ? { view: "reports" } : {}),
      ...(status ? { status } : {}),
      ...(codes && query.app && APP.test(query.app) ? { app: query.app } : {}),
      ...(q ? { q } : {}),
      ...(after && (codes ? after.length <= CODE_CURSOR_MAX && /^[\w-]+$/.test(after) : APPROVAL_AFTER.test(after)) ? { after } : {}),
    };
  }
  if (sec === "groups" || sec === "effective") return { sec, ...(UUID.test(id) ? { id } : {}) };
  // The history page with older changes, as a page number.
  if (sec === "history") return { sec, ...(/^[2-9]$|^[1-9]\d{1,2}$/.test(query.after ?? "") ? { after: query.after } : {}) };
  return { sec };
};

/** The section the address opens; without one the area opens on all automations. */
export const codeAreaSection = (query: CodeAreaQuery): CodeAreaSection => query.sec ?? "code";

/** The sign of each section in the admin bar. */
export const CODE_SECTION_ICON: Record<CodeAreaSection, string> = {
  approvals: "inbox",
  code: "bolt",
  policy: "table-options",
  groups: "users-group",
  effective: "user-search",
  history: "history",
  cleanup: "recycle",
  databases: "database",
  limits: "gauge",
  runners: "server-2",
};

/** Rows grouped as the policy table shows them. */
export const CODE_POLICY_ROW_GROUPS: readonly { key: "grpRead" | "grpSilent" | "grpAsk" | "grpAiNet"; rows: CodePolicyRow[] }[] = [
  { key: "grpRead", rows: ["read"] },
  { key: "grpSilent", rows: CODE_POLICY_ROWS.filter((row) => row.startsWith("silent_")) },
  { key: "grpAsk", rows: CODE_POLICY_ROWS.filter((row) => row.startsWith("ask_")) },
  { key: "grpAiNet", rows: ["ai", "ai_chat_you", "internet", "public_routes", "owner_data", "page_scripts"] },
];

/** The capability policy each row stands for, as application authors write it. */
export const codePolicyRowCode = (row: CodePolicyRow): string =>
  row === "read"
    ? "query"
    : row === "ai_chat_you"
      ? "ai.chat.send"
      : row === "ai"
        ? "ai"
        : row === "internet"
          ? "http.fetch"
          : row === "public_routes"
            ? "{ public: true }"
            : row === "owner_data"
              ? '{ audience: "owner-data" }'
              : row === "page_scripts"
                ? "{ scripts: true }"
                : row.replace(/^(silent|ask)_/, "$1: ");

/** Limits shown under Administration › Code › Limits, in this order. */
export const CODE_LIMIT_KEYS = [
  "core.code.wall_clock_ms",
  "core.code.file_bytes",
  "core.code.calls_per_run",
  "core.code.calls_per_second",
  "core.code.database_bytes",
  "core.code.database_owner_bytes",
  "core.code.database_unused_days",
  "rsql.url",
  "rsql.api_token",
  "rsql.allowed_targets",
  "core.code.ai_budget_usd",
  "core.code.ai_daily_budget_usd",
  "core.code.ai_owner_daily_budget_usd",
  "core.code.concurrency_per_code",
  "core.code.concurrency_per_owner",
] as const;

/** The left pane stays put across the five detail tabs. Its cursor belongs to the list, never to the detail. */
export function automationList(query: CodeAreaQuery, decided = false): CodeAreaQuery {
  const { q, after, status, app, view } = query;
  if ((query.list ?? query.sec ?? "code") === "code") return { sec: "code", status, app, view, q, after };
  return { sec: "approvals", tab: query.list === "decided" || query.tab === "decided" || decided ? "decided" : undefined, q, after };
}
export function reviewAddress(query: CodeAreaQuery, id: string, tab?: "code" | "diff"): CodeAreaQuery {
  const list = automationList(query);
  return { ...list, sec: "approvals", id, tab, list: list.sec === "code" ? "code" : undefined };
}
