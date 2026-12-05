import type { CodeOwnerAccount } from "@k2b/cloud/contracts";
import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import { codePageFixture } from "@k2b/cloud/ssr/code-page/code-page.fixture";
import type { BaseCode } from "../model";
import { v2Paths } from "../paths";
import { WERKSTATT_BASE } from "./bases";

/** The Code account of Werkstatt as Core's `code.owner.account` answers it. */
export const WERKSTATT_CODE_ACCOUNT: CodeOwnerAccount = {
  principal: { type: "service_account", serviceAccountId: "66666666-6666-4666-8666-666666666666" },
  status: "active",
  display: {
    displayName: "Code von Werkstatt",
    serviceAccountKind: "code",
    serviceAccountDescription: "Dienstkonto des Codes der Base Werkstatt",
    serviceAccountHandle: "code-werkstatt-7f3a",
  },
};

/** The base Werkstatt as a target of its own Code. */
const werkstattTarget = {
  key: "own",
  ref: { type: "grids.v2_base", id: WERKSTATT_BASE.id },
  title: WERKSTATT_BASE.name,
  typeTitle: "Base",
  icon: "ti ti-table",
  own: true,
  href: v2Paths.base(WERKSTATT_BASE.id),
};

type CodePageReady = Extract<CodePageData["state"], { kind: "ready" }>;

/** The newest run was refused when it changed a record of Werkstatt: the account has no Edit on its own base. */
const refusedAtWerkstatt = (state: CodePageReady): CodePageReady => ({
  ...state,
  targets: [{ target: werkstattTarget, operations: ["grids.v2.records.list", "grids.v2.record.update"], newOperations: [] }],
  operationLabels: {
    "grids.v2.records.list": { title: "Datensätze lesen", app: "Grids", kind: "query" },
    "grids.v2.record.update": { title: "Datensatz ändern", app: "Grids", kind: "action" },
  },
  refusal:
    state.refusal?.kind === "target_refused"
      ? { ...state.refusal, call: { capability: "grids.v2.record.update", title: "Datensatz ändern", target: werkstattTarget } }
      : state.refusal,
  account: WERKSTATT_CODE_ACCOUNT,
});

/** The pages of Werkstatt's Code that Core lets a member open (mockup "Rechnung ausstellen", "Mahnliste"). */
const WERKSTATT_PAGES = {
  pages: [
    { entrypoint: "route:rechnung", title: "Rechnung ausstellen", path: "/rechnung", isRoot: false, href: "/code/c_w7f3a9/rechnung" },
    { entrypoint: "route:mahnliste", title: "Mahnliste", path: "/mahnliste", isRoot: false, href: "/code/c_w7f3a9/mahnliste" },
  ],
  hasMore: false,
};

/**
 * The Code of the base "Werkstatt" as `loadCodePage` reads it: the platform's fixture (its automations and runs) owned by
 * the base, at the base's address. `empty` is a base without Code; `hidden` a member who may not see it; `reader` one
 * who only reads it; `refused` a Code whose newest run Werkstatt refused.
 */
export const werkstattCode = (
  state: { empty?: boolean; hidden?: boolean; reader?: boolean; refused?: boolean; tab?: string | null } = {},
): CodePageData => {
  const data = codePageFixture(state.hidden ? "no-access" : state.empty ? "empty" : state.refused ? "refused" : "with-pages", "de");
  const owned: CodePageData = {
    ...data,
    owner: { kind: "resource", ref: { type: "grids.v2_base", id: WERKSTATT_BASE.id }, title: WERKSTATT_BASE.name, typeTitle: "Base" },
    href: v2Paths.automations(WERKSTATT_BASE.id),
    canManageOwner: !state.reader && !state.hidden,
  };
  if (owned.state.kind === "no-access") return { ...owned, state: { kind: "no-access", pages: WERKSTATT_PAGES } };
  if (owned.state.kind !== "ready") return owned;
  const tab = state.tab;
  const opened = tab === "runs" || tab === "routes" || tab === "code" || tab === "rights" ? tab : "overview";
  const ready = state.refused ? refusedAtWerkstatt(owned.state) : owned.state;
  return {
    ...owned,
    tab: state.reader && (opened === "code" || opened === "rights") ? "overview" : opened,
    state: { ...ready, permission: state.reader ? "reader" : ready.permission },
  };
};

/** The sidebar's Code of Werkstatt: two pages (mockup "Rechnung ausstellen", "Mahnliste"), a dot while it needs someone. */
export const werkstattBaseCode = (attention = false, pages = true): BaseCode => ({
  attention,
  pages: pages
    ? [
        { title: "Rechnung ausstellen", href: "/code/c_w7f3a9/rechnung" },
        { title: "Mahnliste", href: "/code/c_w7f3a9/mahnliste" },
      ]
    : [],
});
