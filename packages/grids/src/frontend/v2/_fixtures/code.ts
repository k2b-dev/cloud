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
const refusedAtWerkstatt = (state: CodePageReady): CodePageReady => {
  const words = state.words;
  const current = words?.current;
  return {
    ...state,
    targets: [{ target: werkstattTarget, operations: ["grids.v2.records.list", "grids.v2.record.update"], newOperations: [] }],
    operationLabels: {
      "grids.v2.records.list": { title: "Datensätze lesen", app: "Grids", kind: "query" },
      "grids.v2.record.update": { title: "Datensatz ändern", app: "Grids", kind: "action" },
    },
    // The canonical projection must name the same declarations as the refused call and the page's target.
    words:
      words && current
        ? {
            ...words,
            current: {
              ...current,
              mayDo: {
                items: [{ text: "Datensätze lesen und ändern · Base Werkstatt", app: "Grids", icon: "tabler:table" }],
                more: 0,
                moreText: null,
                rights: {
                  items: [
                    { operation: "grids.v2.records.list", title: "Datensätze lesen", kind: "query" as const },
                    { operation: "grids.v2.record.update", title: "Datensatz ändern", kind: "action" as const },
                  ].map((right) => ({
                    ...right,
                    target: werkstattTarget.ref,
                    targetLabel: "Grids · Werkstatt",
                    introduced: {
                      id: current.versionId,
                      number: current.number,
                      at: current.submittedAt,
                    },
                    granted: null,
                    revoked: null,
                    removedIn: null,
                    policy: "automatic" as const,
                  })),
                  more: 0,
                  moreText: null,
                },
              },
            },
          }
        : words,
    refusal:
      state.refusal?.kind === "target_refused"
        ? { ...state.refusal, call: { capability: "grids.v2.record.update", title: "Datensatz ändern", target: werkstattTarget } }
        : state.refusal,
    account: WERKSTATT_CODE_ACCOUNT,
  };
};

/** The words of Werkstatt's two scheduled automations, by the platform fixture's entrypoints (their cron stays). */
const WERKSTATT_SCHEDULES: Record<string, string> = {
  lieferungenEintragen: "Gleicht neue Zahlungen mit offenen Rechnungen ab",
  wochenbericht: "Bereitet die Mahnungen der Woche vor",
};
const WERKSTATT_DESCRIPTION =
  "Seiten und Automationen der Base Werkstatt: Rechnungen ausstellen, Zahlungen abgleichen und Mahnungen vorbereiten. Die Bank meldet Zahlungseingänge über einen Webhook.";

/**
 * A ready Code as Werkstatt has it (mockup code-ueberall v4, Grids): the platform fixture's runs and state, its two
 * schedules in the words of a base, and the invoice pages, the CSV and the bank's webhook of the platform's routes
 * fixture.
 */
const asWerkstatt = (state: CodePageReady): CodePageReady => {
  const routes = codePageFixture("routes", "de").state;
  if (routes.kind !== "ready") throw new Error("Expected the ready routes fixture");
  const schedules = (state.automations ?? [])
    .filter((automation) => automation.kind !== "route")
    .map((automation) => ({ ...automation, title: WERKSTATT_SCHEDULES[automation.entrypoint] ?? automation.title }));
  const words = state.words?.current
    ? {
        ...state.words,
        current: { ...state.words.current, description: { ...state.words.current.description, text: WERKSTATT_DESCRIPTION } },
      }
    : state.words;
  return {
    ...state,
    pages: routes.pages,
    automations: [...schedules, ...(routes.automations ?? []).filter((automation) => automation.kind === "route")],
    routeCounts: routes.routeCounts,
    words,
  };
};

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
  const ready = asWerkstatt(state.refused ? refusedAtWerkstatt(owned.state) : owned.state);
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
