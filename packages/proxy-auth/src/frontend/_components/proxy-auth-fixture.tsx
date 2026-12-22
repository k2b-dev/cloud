import { LocaleProvider } from "@k2b/ui";
import type { NavProps } from "@k2b/ui/v2";
import { clientRow } from "../client-row";
import ProxyAuthScreen from "./ProxyAuthScreen";
import { fixtureClients, fixtureFigures, fixtureList, type ProxyAuthFixtureData } from "./proxy-auth-fixture-data";

// The Proxy Auth screen from invented clients (see `proxy-auth-fixture-data.ts`), worded as the page words them.

const harnessNav: NavProps = {
  title: "Administration",
  icon: "settings",
  groups: [{ items: [{ label: "Proxy-Authentifizierung", icon: "shield-half", href: "/admin/proxy-auth", current: true }] }],
};

/** `nav` is the shell's own admin navigation when the screen stands in the real page (dialog pictures). */
export const ProxyAuthFixture = (props: { search: string; data?: ProxyAuthFixtureData; nav?: NavProps }) => {
  const all = fixtureClients(props.data ?? "normal");
  // the search as the service matches it
  const search = new URLSearchParams(props.search).get("search") ?? "";
  const page = Number(new URLSearchParams(props.search).get("page") ?? 1);
  const clients = fixtureList(all, search, page);
  return (
    <LocaleProvider locale="de">
      <ProxyAuthScreen
        nav={props.nav ?? harnessNav}
        baseUrl="https://cloud.example.test"
        clients={clients.items.map((client) => clientRow(client, "de"))}
        paging={{ page, total: clients.total }}
        selected={null}
        open={new URLSearchParams(props.search).get("client")}
        tab={new URLSearchParams(props.search).get("tab") === "setup" ? "setup" : "clients"}
        search={search}
        accent="#334155"
        figures={fixtureFigures(all)}
      />
    </LocaleProvider>
  );
};
