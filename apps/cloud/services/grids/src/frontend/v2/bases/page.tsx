import { type AuthContext, auth, getDateConfig, getLocale, getUserBackedActor } from "@k2b/cloud/server";
import { getDisplayRuntimeContext, Layout, visiblePanelProviders } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { ssr } from "../../../config";
import { type BaseCaller, baseCaller, listBaseAccess, memberBase, requireBase } from "../../../v2/access";
import { baseStorage, getBase, listBases } from "../../../v2/bases";
import { gridsLive } from "../../../v2/live";
import { settingsRetention } from "../../../v2/retention-review";
import { templateSummaries } from "../../../v2/templates/summaries";
import { getTransfer } from "../../../v2/transfers";
import { startBaseCode } from "../code/code-nav";
import { BASE_SETTINGS_TABS, v2Paths } from "../paths";
import { belowBase } from "../titles";
import type { ImportAsked } from "../transfer/ImportFlow";
import BaseHome from "./BaseHome.island";
import BaseSettings from "./BaseSettings.island";
import { newBaseAsked } from "./CreateBaseDialog";
import FirstStart from "./FirstStart.island";
import { basesMessages } from "./messages";

/**
 * The import the address names (`?import=<id>&name=…&file=…`), so a reload shows its dialog again; any other id shows
 * none.
 */
const importAsked = async (
  query: { import?: string; name?: string; file?: string },
  caller: BaseCaller,
): Promise<ImportAsked | undefined> => {
  if (!query.import) return undefined;
  const transfer = await getTransfer(query.import, caller);
  return transfer.ok && transfer.data.kind === "import" ? { transfer: transfer.data, name: query.name, file: query.file } : undefined;
};

/** The switcher lists at most this many bases: the API's own page cap. */
const SWITCHER_LIMIT = 1000;

const memberEntries = async (id: string, caller: BaseCaller, locale: string) => {
  const access = await requireBase(id, caller, "read", undefined, memberBase);
  return access?.id ? listBaseAccess(access.id, undefined, locale) : null;
};

/** The bases of the switcher, by name; none when they could not be read (`GridsV2Frame` offers to read them again). */
export const switcherOf = async (caller: BaseCaller) => {
  const listed = await listBases(caller, { limit: SWITCHER_LIMIT });
  return listed.ok
    ? listed.data.map(({ id, name, icon, color }) => ({ id, name, icon, color })).sort((a, b) => a.name.localeCompare(b.name))
    : [];
};

/** What the address asks a base's home to make (the sidebar's "Neu"): a table or a page. */
const newAsked = (what: string | undefined) => (what === "table" || what === "page" ? what : undefined);

/**
 * `/app/grids`: Grids has no overview of bases (decided 29.11.). With a base it opens the one changed last, and
 * what the address asks for (a new base, an open import) goes along, since a base's home offers both; without one it
 * shows the first start, which makes the first base.
 */
export const entryPage = ssr<AuthContext>(async (c) => {
  const caller = baseCaller(auth.getAuthority(c));
  const listed = await listBases(caller, { limit: SWITCHER_LIMIT });
  if (!listed.ok) return ssr.error(c, listed.error.status);
  const last = listed.data.reduce<(typeof listed.data)[number] | undefined>(
    (best, base) => (!best || base.updatedAt > best.updatedAt ? base : best),
    undefined,
  );
  if (last) return c.redirect(`${v2Paths.base(last.id)}${new URL(c.req.url).search}`, 302);
  const templates = templateSummaries(getLocale(c));
  const importing = await importAsked(c.req.query(), caller);
  return () => (
    <Layout c={c} fullWidth ui="v2" title="Grids">
      <FirstStart templates={templates} asked={newBaseAsked(c.req.query(), templates)} importing={importing} />
    </Layout>
  );
});

/**
 * A base's home: its head, its tables with what is new since Monday 00:00 in the viewer's time zone, and the last
 * changes. Its members are the people, groups and accounts with a grant of their own.
 */
export const homePage = ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const code = startBaseCode(c, c.req.param("baseId") ?? "");
  const liveCursor = await gridsLive.cursor();
  const dateConfig = getDateConfig(c);
  const now = new Date();
  const since = dates.startOfWeek(now, dateConfig).toISOString();
  const base = await getBase(c.req.param("baseId") ?? "", caller, { since });
  if (!base.ok) return ssr.error(c, base.error.status);
  const [entries, bases, importing] = await Promise.all([
    memberEntries(base.data.id, caller, getLocale(c)),
    switcherOf(caller),
    importAsked(c.req.query(), caller),
  ]);
  const nav = await code.settle(base.data.permission === "admin");
  const members =
    entries && entries.filter((entry) => entry.principal.type !== "authenticated" && entry.principal.type !== "public").length;
  // "Neu" asks the first visible assistant that writes code for a page or an automation
  const user = getUserBackedActor(c) ?? undefined;
  const assistant = user
    ? visiblePanelProviders(getDisplayRuntimeContext(c).apps, user, getLocale(c)).find((provider) => provider.code)
    : undefined;
  return () => (
    <Layout c={c} context={{ scope: { type: "grids.base", id: base.data.id } }} fullWidth ui="v2" headTitle="page" title={base.data.name}>
      <BaseHome
        assistant={assistant ? { provider: assistant.id, label: assistant.label } : undefined}
        base={base.data}
        bases={bases}
        members={members}
        now={now.toISOString()}
        timeZone={dateConfig.timeZone ?? "UTC"}
        since={since}
        liveCursor={liveCursor}
        create={newAsked(c.req.query("new"))}
        newBase={newBaseAsked(c.req.query(), templateSummaries(getLocale(c)))}
        importing={importing}
        code={nav}
      />
    </Layout>
  );
});

/**
 * A base's settings, the tabs Allgemein and Zugriff; every member reads them, who manages the base changes them.
 * Allgemein also reads what the base holds and what it keeps.
 */
export const settingsPage = ssr<AuthContext>(async (c) => {
  const tab = BASE_SETTINGS_TABS.find((entry) => entry === (c.req.param("tab") ?? "allgemein"));
  if (!tab) return ssr.error(c, 404);
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const code = startBaseCode(c, c.req.param("baseId") ?? "");
  const liveCursor = await gridsLive.cursor();
  const base = await getBase(c.req.param("baseId") ?? "", caller);
  if (!base.ok) return ssr.error(c, base.error.status);
  const general = tab === "allgemein";
  const [entries, bases, storage, retention] = await Promise.all([
    memberEntries(base.data.id, caller, getLocale(c)),
    switcherOf(caller),
    general ? baseStorage(base.data.id) : null,
    // the summary and the review's count, as the settings read them again after a hold changes
    general ? settingsRetention(base.data, caller) : null,
  ]);
  const nav = await code.settle(base.data.permission === "admin");
  const { t } = basesMessages.resolve([getLocale(c)]);
  return () => (
    <Layout c={c} fullWidth ui="v2" title={belowBase(base.data, t.settingsOf({ base: base.data.name }))}>
      <BaseSettings
        liveCursor={liveCursor}
        base={base.data}
        bases={bases}
        tab={tab}
        entries={entries ?? []}
        storage={storage}
        retention={retention?.summary ?? null}
        expired={retention?.expired ?? null}
        now={new Date().toISOString()}
        timeZone={getDateConfig(c).timeZone ?? "UTC"}
        code={nav}
      />
    </Layout>
  );
});
