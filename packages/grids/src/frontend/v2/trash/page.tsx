import { type AuthContext, getDateConfig } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { z } from "zod";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { getBase } from "../../../v2/bases";
import { listExpiredRecords } from "../../../v2/retention-review";
import { trashBasesScreenPage, trashRecordsPage } from "../../../v2/trash-views";
import { switcherOf } from "../bases/page";
import { startBaseCode } from "../code/code-nav";
import { belowBase } from "../titles";
import ExpiredScreen from "./ExpiredScreen.island";
import { REVIEW_PAGE } from "./expired-api";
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
  const code = startBaseCode(c, c.req.param("baseId") ?? "");
  const result = await trashRecordsPage(c.req.param("baseId") ?? "", { table: c.req.query("table"), after }, caller);
  if (!result.ok) return ssr.error(c, result.error.status);
  const { base, bases, table, page } = result.data;
  const initial = page && table ? recordTrashView(page, table, base.permission) : page === null ? null : { entries: [], next: null };
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  const nav = await code.settle(base.permission === "admin");
  return () => (
    <Layout c={c} fullWidth ui="v2" title={belowBase(base, base.name)}>
      <TrashScreen base={base} bases={bases} table={table} page={initial} after={after} timeZone={timeZone} code={nav} />
    </Layout>
  );
});

/** The trash's tab "Frist erreicht": one page of the base's review; a review that cannot be read now shows its retry. */
export const expiredPage = ssr<AuthContext>(async (c) => {
  const caller: BaseCaller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const after = c.req.query("after");
  const code = startBaseCode(c, c.req.param("baseId") ?? "");
  const base = await getBase(c.req.param("baseId") ?? "", caller, { activity: false });
  if (!base.ok) return ssr.error(c, base.error.status);
  const [page, bases] = await Promise.all([listExpiredRecords(base.data.id, { after, limit: REVIEW_PAGE }, caller), switcherOf(caller)]);
  // a page of an older generation or a review that cannot be read now: the screen offers to read again
  if (!page.ok && page.error.status !== 503 && page.error.status !== 409) return ssr.error(c, page.error.status);
  const nav = await code.settle(base.data.permission === "admin");
  return () => (
    <Layout c={c} fullWidth ui="v2" title={belowBase(base.data, base.data.name)}>
      <ExpiredScreen
        base={base.data}
        bases={bases}
        page={page.ok ? page.data : null}
        failure={page.ok ? undefined : { status: page.error.status, code: page.error.code }}
        after={after}
        now={new Date().toISOString()}
        timeZone={getDateConfig(c).timeZone ?? "UTC"}
        code={nav}
      />
    </Layout>
  );
});
