import type { PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { AccessEntry, CodeOwnerAccount } from "@k2b/cloud/contracts";
import { type AuthContext, getLocale, readCodeOwnerAccount } from "@k2b/cloud/server";
import { Layout, loadCodePage } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { ssr } from "../../../config";
import { type BaseCaller, listBaseAccess } from "../../../v2/access";
import { getBase } from "../../../v2/bases";
import { switcherOf } from "../bases/page";
import { v2Paths } from "../paths";
import Automations from "./Automations.island";
import { baseCodeRef, startBaseCode } from "./code-nav";
import { codeMessages } from "./messages";

/**
 * The base's Code account without Edit on the base itself, as the access dialog's proposal: Edit for that account,
 * which who manages the base reviews and saves. Only a direct grant of Edit or Manage counts; a disabled account
 * (its Code is being deleted) gets no proposal.
 */
export const missingCodeGrant = (account: CodeOwnerAccount | null, entries: readonly AccessEntry[]): PendingAccessEntry[] => {
  if (account?.status !== "active") return [];
  const granted = entries.some(
    (entry) =>
      entry.principal.type === "service_account" &&
      entry.principal.serviceAccountId === account.principal.serviceAccountId &&
      (entry.permission === "write" || entry.permission === "admin"),
  );
  return granted ? [] : [{ principal: account.principal, permission: "write", display: account.display }];
};

/** The base's Code account for who manages it, from the person's own request; a failed lookup leaves the note out. */
const codeAccount = (c: Context, baseId: string) =>
  readCodeOwnerAccount(baseCodeRef(baseId), {
    cookie: c.req.header("cookie"),
    authorization: c.req.header("authorization"),
    locale: getLocale(c),
    requestId: c.req.header("x-request-id"),
    signal: c.req.raw.signal,
  }).catch(() => null);

/**
 * `/:baseId/-/automationen`: the base's Code as the shared Code page of `@k2b/cloud` (mockup cloud-dev/code-ueberall
 * v4, Grids). Grids checks the base; Core decides which Code the person sees and may change. Who manages the base also
 * learns when the Code's own account has no Edit on the base, with the access dialog ready to give it.
 */
export const automationsPage = ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const baseId = c.req.param("baseId") ?? "";
  const code = startBaseCode(c, baseId);
  const base = await getBase(baseId, caller, { activity: false });
  if (!base.ok) return ssr.error(c, base.error.status);
  const manages = base.data.permission === "admin";
  const [page, bases, entries, account] = await Promise.all([
    loadCodePage(c, {
      owner: { ref: baseCodeRef(base.data.id), title: base.data.name },
      href: v2Paths.automations(base.data.id),
      // who manages the base may create and switch on its Code; Core checks this again on every change
      canManageOwner: manages,
    }),
    switcherOf(caller),
    manages ? listBaseAccess(base.data.id) : Promise.resolve([]),
    manages ? codeAccount(c, base.data.id) : Promise.resolve(null),
  ]);
  const pending = page.state.kind === "ready" ? missingCodeGrant(account, entries) : [];
  const nav = await code.settle(manages);
  return () => (
    <Layout c={c} fullWidth ui="v2" title={codeMessages.resolve([getLocale(c)]).t.codeOf({ base: base.data.name })}>
      <Automations base={base.data} bases={bases} code={page} nav={nav} grant={pending.length ? { entries, pending } : null} />
    </Layout>
  );
});

/** An address a base's Code had before it got its own page keeps working, with its query (`?tab=runs&run=…`). */
export const toAutomations = (tab?: string) =>
  ssr<AuthContext>((c) => {
    const query = new URL(c.req.url).searchParams;
    if (tab && !query.has("tab")) query.set("tab", tab);
    return c.redirect(`${v2Paths.automations(c.req.param("baseId") ?? "")}${query.size ? `?${query}` : ""}`, 302);
  });
