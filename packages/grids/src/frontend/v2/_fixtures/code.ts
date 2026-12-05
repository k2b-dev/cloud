import type { PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { CodeOwnerAccount } from "@k2b/cloud/contracts";
import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import { codePageFixture } from "@k2b/cloud/ssr/code-page/code-page.fixture";
import type { BaseCode } from "../model";
import { v2Paths } from "../paths";
import { WERKSTATT_BASE } from "./bases";

/**
 * The Code of the base "Werkstatt" as `loadCodePage` reads it: the platform's fixture (its automations and runs) owned by
 * the base, at the base's address. `empty` is a base without Code; `hidden` a member who may not see it; `reader` one who only reads it.
 */
export const werkstattCode = (state: { empty?: boolean; hidden?: boolean; reader?: boolean; tab?: string | null } = {}): CodePageData => {
  const data = codePageFixture(state.hidden ? "no-access" : state.empty ? "empty" : "with-pages", "de");
  const owned: CodePageData = {
    ...data,
    owner: { kind: "resource", ref: { type: "grids.v2_base", id: WERKSTATT_BASE.id }, title: WERKSTATT_BASE.name, typeTitle: "Base" },
    href: v2Paths.automations(WERKSTATT_BASE.id),
    canManageOwner: !state.reader && !state.hidden,
  };
  if (owned.state.kind !== "ready") return owned;
  const tab = state.tab;
  const opened = tab === "runs" || tab === "routes" || tab === "code" || tab === "rights" ? tab : "overview";
  return {
    ...owned,
    tab: state.reader && (opened === "code" || opened === "rights") ? "overview" : opened,
    state: { ...owned.state, permission: state.reader ? "reader" : owned.state.permission },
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

/** The proposal "Zugriff geben" opens the dialog with: Edit for the Code account. */
export const WERKSTATT_CODE_GRANT: PendingAccessEntry[] = [
  { principal: WERKSTATT_CODE_ACCOUNT.principal, permission: "write", display: WERKSTATT_CODE_ACCOUNT.display },
];
