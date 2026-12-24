import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { get } from "@k2b/cloud/services";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { matchesClientSearch } from "../client-search";
import { ACCENT, ssr } from "../config";
import { CLIENTS_PER_PAGE, ProxyAuthClientListQuerySchema, ProxyAuthClientParamSchema } from "../contracts";
import { proxyAuthService } from "../service";
import ProxyAuthScreen from "./_components/ProxyAuthScreen.island";
import { clientRow } from "./client-row";
import { proxyAuthMessages } from "./messages";

/** Proxy Auth on v2: the ForwardAuth clients, one open beside the list (`client=<id>`), and the Traefik setup. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = proxyAuthMessages.resolve([locale]);
  const search = (c.req.query("search") ?? "").trim().slice(0, 200);
  const page = ProxyAuthClientListQuerySchema.shape.page.safeParse(c.req.query("page")).data ?? 1;
  const tab = c.req.query("tab") === "setup" ? "setup" : "clients";
  const open = tab === "clients" ? c.req.query("client")?.slice(0, 100) || null : null;
  const [clients, figures, rawAppUrl] = await Promise.all([
    proxyAuthService.client.list({ pagination: { page, perPage: CLIENTS_PER_PAGE }, filter: { query: search } }),
    proxyAuthService.client.summary(),
    get<string>("app.url"),
  ]);
  // A bookmark can predate a page number, or a rename can move the selected row to a different batch.
  const selected =
    open && !clients.items.some((client) => client.id === open) && ProxyAuthClientParamSchema.shape.id.safeParse(open).success
      ? await proxyAuthService.client.get({ id: open })
      : null;
  const baseUrl = rawAppUrl.startsWith("http") ? rawAppUrl : `https://${rawAppUrl}`;

  return () => (
    <AdminLayout c={c} ui="v2" title={t.appName}>
      <ProxyAuthScreen
        nav={adminNavigation(c)}
        baseUrl={baseUrl}
        open={open}
        search={search}
        tab={tab}
        accent={ACCENT}
        figures={figures}
        paging={{ page, total: clients.total }}
        clients={clients.items.map((client) => clientRow(client, locale))}
        selected={selected && matchesClientSearch(selected, search) ? clientRow(selected, locale) : null}
      />
    </AdminLayout>
  );
});
