import { type AuthContext, auth, getDateConfig, getLocale, getUserBackedActor } from "@k2b/cloud/server";
import { getDisplayRuntimeContext, Layout, visiblePanelProviders } from "@k2b/cloud/ssr";
import { z } from "zod";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { baseCaller } from "../../../v2/access";
import { getBase, listBases, openEngine } from "../../../v2/bases";
import { getSaved, listRuns, listSaved } from "../../../v2/sql";
import { startBaseCode } from "../code/code-nav";
import { v2Messages } from "../messages";
import { firstText, listOf, type SavedSql, type SqlRun } from "./model";
import SqlConsole from "./SqlConsole.island";
import { sqlTables } from "./tables";

/**
 * A base's SQL console (`/:baseId/-/sql`): its tables as read views, the person's saved queries and last runs, all
 * read here so the first render is whole; the island runs queries. `?q=` opens a saved query.
 */
export default ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const baseId = c.req.param("baseId") ?? "";
  const code = startBaseCode(c, baseId);
  const base = await getBase(baseId, caller, { activity: false });
  if (!base.ok) return ssr.error(c, base.error.status);
  // getBase authorized the caller; the engine only lends the schema
  const [engine, bases, saved, runs] = await Promise.all([
    openEngine(base.data.id),
    listBases(caller, { limit: 1000 }),
    listSaved(base.data.id, caller),
    listRuns(base.data.id, caller),
  ]);
  if (!engine.ok) return ssr.error(c, engine.error.status);
  const tables = sqlTables(engine.data.schema.tables);
  const savedList = saved.ok ? saved.data : listOf<SavedSql>([]);
  const runList = runs.ok ? runs.data : listOf<SqlRun>([]);
  const nav = await code.settle(base.data.permission === "admin");
  const asked = z.string().uuid().safeParse(c.req.query("q"));
  // a saved query past the first page is read on its own, so a reload opens it too
  const listed = asked.success ? savedList.items.find((item) => item.id === asked.data) : undefined;
  const found = asked.success && !listed ? await getSaved(base.data.id, asked.data, baseCaller(auth.getAuthority(c))) : undefined;
  const open = listed ?? (found?.ok ? found.data : undefined);
  const user = getUserBackedActor(c) ?? undefined;
  const assistant = user
    ? visiblePanelProviders(getDisplayRuntimeContext(c).apps, user, getLocale(c)).find((provider) => provider.code)
    : undefined;
  return () => (
    // on the phone the shell's bar names the page, as the table pages do, and carries the page's one "…"
    <Layout
      c={c}
      context={{ scope: { type: "grids.base", id: base.data.id } }}
      fullWidth
      ui="v2"
      headTitle="page"
      title={v2Messages.resolve([getLocale(c)]).t.sqlConsole}
    >
      <SqlConsole
        base={base.data}
        bases={bases.ok ? bases.data.map(({ id, name, icon, color }) => ({ id, name, icon, color })) : []}
        data={{
          baseId,
          baseName: base.data.name,
          tables,
          saved: savedList,
          runs: runList,
          open: open ?? null,
          text: firstText(tables, open, runList.items),
          assistant: assistant ? { provider: assistant.id, label: assistant.label } : null,
          now: new Date().toISOString(),
          timeZone: getDateConfig(c).timeZone ?? "UTC",
        }}
        code={nav}
      />
    </Layout>
  );
});
