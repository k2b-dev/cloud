import { installPageSwap, listenPopState, navigate } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { Bar, Button, Nav, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { ServiceAccounts } from "../v2";

/**
 * The section where an application puts it: in a pane, below something of its own. The test answers its requests.
 * `<html data-object>` is the ID of the object. With `?view=` the page has two views in one address, as tabs have.
 */
const { lang, dataset } = document.documentElement;
const viewOf = (url: URL) => url.searchParams.get("view");
const [view, setView] = createSignal(viewOf(new URL(window.location.href)));
const open = (next: string) => {
  navigate(`?view=${next}`, { scroll: "manual", viewTransition: false });
  setView(next);
};
const Page = () => {
  onCleanup(listenPopState(({ url }) => setView(viewOf(url))));
  return (
    <LocaleProvider locale={lang}>
      <Workspace sidebar={<Nav title="Shelves" icon="books" groups={[]} />}>
        <Pane label="Shelf" head={<Bar start={<Text type="lead">Harbour shelf</Text>} />}>
          <Section title="Shelf">
            <Text>12 boxes</Text>
            <Show when={view()}>
              <Button onClick={() => open("accounts")}>Show the accounts</Button>
            </Show>
          </Section>
          <Show when={view() !== "boxes"}>
            <ServiceAccounts type="shelves.shelf" id={dataset.object ?? ""} />
          </Show>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
const root = document.createElement("div");
root.className = "k2-ui";
if (view()) {
  // Inside the one part of the page that a page swap replaces, as Cloud renders it.
  const shell = document.createElement("div");
  shell.dataset.navShell = "shelves";
  shell.dataset.navScope = "/shelf";
  root.dataset.navRoot = "";
  shell.append(root);
  document.body.append(shell);
  installPageSwap();
} else document.body.append(root);
render(Page, root);
