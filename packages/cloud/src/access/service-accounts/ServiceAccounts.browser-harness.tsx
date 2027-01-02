import { installPageSwap, listenPopState, navigate } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { Bar, Button, Nav, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { ServiceAccounts } from "../v2";

/**
 * The section where an application puts it: in a pane, below something of its own. The test answers its requests.
 * `<html data-object>` is the ID of the object, and `data-edit` what the application says about Edit. With `?view=` the page has two views in one address, as tabs have. With
 * `?object=` it shows one of several objects and keeps the chosen one in the address.
 */
const { lang, dataset } = document.documentElement;
const viewOf = (url: URL) => url.searchParams.get("view");
const objectOf = (url: URL) => url.searchParams.get("object") ?? dataset.object ?? "";
const [view, setView] = createSignal(viewOf(new URL(window.location.href)));
const [object, setObject] = createSignal(objectOf(new URL(window.location.href)));
const [revision, setRevision] = createSignal(0);
const show = (url: URL) => {
  setView(viewOf(url));
  setObject(objectOf(url));
};
const open = (search: string) => {
  navigate(search, { scroll: "manual", viewTransition: false });
  show(new URL(window.location.href));
};
/** What the application says about a level at one account, by its ID or "new". */
const [limits, setLimits] = createSignal<Record<string, Partial<Record<string, string>>>>({});
const [changes, setChanges] = createSignal(0);
const [reads, setReads] = createSignal(0);
/** With a text here the page fails to follow: both of its callbacks end with this error. */
const [pageFailure, setPageFailure] = createSignal("");
const follow = async () => {
  if (pageFailure()) throw new Error(pageFailure());
};
// For the test: a step to another address of the page, an app that shows another object without one, and an app that
// changed the access somewhere else.
Object.assign(window, {
  openAddress: open,
  showObject: setObject,
  accessChanged: () => setRevision((now) => now + 1),
  setLimits,
  changes,
  reads,
  setPageFailure,
});
const chosen = new URL(window.location.href).searchParams.has("object");
const Page = () => {
  onCleanup(listenPopState(({ url }) => show(url)));
  return (
    <LocaleProvider locale={lang}>
      <Workspace sidebar={<Nav title="Shelves" icon="books" groups={[]} />}>
        <Pane label="Shelf" head={<Bar start={<Text type="lead">{chosen ? `Shelf ${object()}` : "Harbour shelf"}</Text>} />}>
          <Section title="Shelf">
            <Text>12 boxes</Text>
            <Show when={view()}>
              <Button onClick={() => open("?view=accounts")}>Show the accounts</Button>
            </Show>
          </Section>
          <Show when={view() !== "boxes"}>
            <ServiceAccounts
              type="shelves.shelf"
              id={object()}
              onChange={() => {
                setChanges((count) => count + 1);
                return follow();
              }}
              onRead={() => {
                setReads((count) => count + 1);
                return follow();
              }}
              accessNote={({ accountId, level }) => limits()[accountId ?? "new"]?.[level]}
              levelDescriptions={dataset.edit ? { write: dataset.edit } : undefined}
              revision={revision()}
            />
          </Show>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
const root = document.createElement("div");
root.className = "k2-ui";
if (view() || chosen) {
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
