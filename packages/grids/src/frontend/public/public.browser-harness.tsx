import { signOutBrowserSession, watchUserSignOut } from "@k2b/cloud/browser/session";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { PublicDocumentShare } from "./documents/[token]/PublicDocumentShare";
import EndKeptAttempts from "./forms/[token]/EndKeptAttempts.island";
import { PublicFormScreen, PublicFormUnavailable } from "./forms/[token]/PublicFormScreen";
import { publicFormFixture, publicHouse } from "./public-fixtures";

// what every Cloud page runs (its layout runtime)
watchUserSignOut();
// a sign-out button of any Cloud page: the server's answer does not matter to the browser's own cleanup
Reflect.set(window, "signOut", (userId: string) => signOutBrowserSession(userId, "signed out").catch(() => undefined));
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const search = new URLSearchParams(location.search);
const worst = search.has("worst");
const fixture = publicFormFixture({
  worst,
  empty: search.has("empty"),
  errors: search.has("errors"),
  rich: search.has("rich"),
  thanks: search.has("thanks"),
  shortChoice: search.has("short"),
  linked: search.has("linked"),
  numbers: search.has("numbers"),
  changed: search.has("changed"),
});
if (search.has("message")) fixture.form.config.successMessage = "Wir melden uns morgen bei dir.";
if (search.has("redirect")) fixture.form.config.redirectUrl = "/share/grids/forms/finished";
fixture.visitor = search.get("visitor");
fixture.publicToken = location.pathname.split("/").at(-1) ?? "frm_test";
const org = { name: publicHouse(worst), logo: "/branding/logo" };
render(
  () => (
    <LocaleProvider locale="de">
      {location.pathname.includes("/documents/") ? (
        <PublicDocumentShare
          sharedBy={org.name}
          document={
            location.pathname.includes("/gone")
              ? undefined
              : {
                  filename: worst
                    ? "Rechnung-2026-11-0182-Gemeinschaftswerkstatt-Fahrrad-und-Lastenradreparatur-Nord-Ost-Ersatzteile-final-v3.pdf"
                    : "RE-2026-0182.pdf",
                  kind: "PDF",
                  size: "84 KB",
                  issued: "Fr., 27.11.2026",
                  validUntil: "Do., 03.12.",
                  left: "noch 2 Tage",
                  endsToday: false,
                  downloadHref: "/share/grids/documents/gdl_test/download",
                }
          }
        />
      ) : location.pathname.includes("/gone") ? (
        <>
          <PublicFormUnavailable
            org={org}
            title="Dieses Formular nimmt keine Antworten mehr an"
            text="Frag die Person, die dir den Link geschickt hat, ob es ein neues gibt."
          />
          <EndKeptAttempts />
        </>
      ) : (
        <PublicFormScreen org={org} {...fixture} />
      )}
    </LocaleProvider>
  ),
  host,
);
