import { type AuthContext, getDateConfig } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { z } from "zod";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { trashBasesScreenPage, trashRecordsPage } from "../../../v2/trash-views";
import { baseTrashView, recordTrashView } from "./model";
import TrashScreen from "./TrashScreen.island";

export const basesTrashPage = ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const after = c.req.query("after");
  const page = await trashBasesScreenPage(caller, { after, limit: 100 });
  if (!page.ok && page.error.status !== 503) return ssr.error(c, page.error.status);
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  const from = z.string().uuid().safeParse(c.req.query("base"));
  const table = z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/)
    .safeParse(c.req.query("table"));
  return () => (
    <Layout c={c} fullWidth ui="v2" title="Grids">
      <TrashScreen
        bases={page.ok ? page.data.bases : []}
        draftsBase={from.success ? from.data : undefined}
        draftsTable={table.success ? table.data : undefined}
        page={page.ok ? baseTrashView(page.data.page) : null}
        after={after}
        timeZone={timeZone}
      />
    </Layout>
  );
});

export const recordsTrashPage = ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const after = c.req.query("after");
  const result = await trashRecordsPage(c.req.param("baseId") ?? "", { table: c.req.query("table"), after }, caller);
  if (!result.ok) return ssr.error(c, result.error.status);
  const { base, bases, table, page } = result.data;
  const initial = page && table ? recordTrashView(page, table, base.permission) : page === null ? null : { entries: [], next: null };
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  return () => (
    <Layout c={c} fullWidth ui="v2" title={base.name}>
      <TrashScreen base={base} bases={bases} table={table} page={initial} after={after} timeZone={timeZone} />
    </Layout>
  );
});
