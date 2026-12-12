import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { Layout, type LoadCodePageOptions, loadCodePage } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { baseCaller } from "../../../v2/access";
import { getBase } from "../../../v2/bases";
import { readTemplateCode } from "../../../v2/templates/code";
import { switcherOf } from "../bases/page";
import { v2Paths } from "../paths";
import { belowBase } from "../titles";
import Automations from "./Automations.island";
import { baseCodeRef, startBaseCode } from "./code-nav";
import { codeMessages } from "./messages";

/**
 * What the page asks Core for a base's Code: the base as owner, this page as the Code's address, and the v2 page's
 * loading (`ui: "v2"`), so the runs tab reads its pages of 50 and its `?automation=` filter.
 */
export const baseCodePageOptions = (
  base: { id: string; name: string },
  manages: boolean,
  ownerPages?: LoadCodePageOptions["ownerPages"],
): LoadCodePageOptions => ({
  owner: { ref: baseCodeRef(base.id), title: base.name },
  href: v2Paths.automations(base.id),
  // who manages the base may create and switch on its Code; Core checks this again on every change
  canManageOwner: manages,
  ui: "v2",
  // the sidebar's read of the pages, so a member who may not see the Code costs one read of them, not two
  ...(ownerPages ? { ownerPages } : {}),
});

/**
 * `/:baseId/-/automationen`: the base's Code as the shared Code page of `@k2b/cloud` (mockup cloud-dev/code-ueberall
 * v4, Grids). Grids checks the base; Core decides which Code the person sees and may change, and reads the Code's
 * account when a run was refused, so Rights can offer "Zugriff geben".
 */
export const automationsPage = ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const baseId = c.req.param("baseId") ?? "";
  const code = startBaseCode(c, baseId);
  const base = await getBase(baseId, caller, { activity: false });
  if (!base.ok) return ssr.error(c, base.error.status);
  const manages = base.data.permission === "admin";
  const [page, bases] = await Promise.all([loadCodePage(c, baseCodePageOptions(base.data, manages, code.pages)), switcherOf(caller)]);
  const nav = await code.settle(manages);
  const templateCode =
    manages &&
    (page.state.kind === "none" || (page.state.kind === "ready" && !page.state.versionsFailed && page.state.versions.length === 0))
      ? !!(await readTemplateCode(base.data.id, baseCaller(auth.getAuthority(c))))
      : false;
  return () => (
    <Layout c={c} fullWidth ui="v2" title={belowBase(base.data, codeMessages.resolve([getLocale(c)]).t.codeOf({ base: base.data.name }))}>
      <Automations base={base.data} bases={bases} code={page} nav={nav} templateCode={templateCode} />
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
