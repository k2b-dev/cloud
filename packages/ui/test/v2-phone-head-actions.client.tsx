import { render } from "solid-js/web";
import { Bar, Button, FilterBar, HeadSearch, Input, ListOrder, Menu, Pane, Path, Text, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// A head as the Assistant draws it, in the shapes a page has (src/v2/phone-head-actions.browser.test.ts): a chat, whose
// head holds where it stands, the search, its menu "…" and "Neuer Chat"; a list, whose head holds where it stands, the
// search and the main action that the workspace repeats as the floating button on the phone; a bare head without a
// start, only the search and the menu "…"; a list with an open detail (on the phone the detail is the page, and no
// main action floats over it); a list whose head marks its main action `floats` but whose workspace has no `primary` ("nofab");
// a list whose head repeats the workspace's `primary` without `floats` ("twin"), the mistake the layout check names;
// a list whose head says only how many there are, quietly, beside its search ("quiet"), and the same words as a link
// ("linked"); a folder whose head holds its path and search, with a quiet toolbar of count, order and layout ("folder",
// as Files draws it); a pane for a wide screen only whose content holds the main action, the phone showing its note ("wide");
// a search with a filter menu at its end, as a plain `Input` ("filter", as Mail draws it) and as a `HeadSearch`
// ("headfilter").

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Set before the fixture mounts: the shape of the page. */
    __k2HeadKind?:
      | "chat"
      | "list"
      | "bare"
      | "detail"
      | "nofab"
      | "twin"
      | "quiet"
      | "linked"
      | "folder"
      | "wide"
      | "filter"
      | "headfilter";
    /** What the head's search sent with Enter. */
    __k2Searched?: string;
    /** What the chat's menu opened. */
    __k2HeadOpened?: string;
  }
}

const kind = window.__k2HeadKind ?? "chat";

// the folder's filters, none set: its toolbar is quiet, so it shares the head's block (`data-block="line"`)
const folderQuery = defineListQuery({
  key: "folder",
  fields: {
    type: field.choice({
      label: "Art",
      options: [
        { value: "directories", label: "Ordner" },
        { value: "files", label: "Dateien" },
      ],
      multiple: false,
      common: true,
    }),
  },
  sort: { options: { name: { label: "Name" } }, default: { field: "name", direction: "asc" } },
});

// the filter at a search's end, as Mail's head has it
const filterMenu = () => (
  <Menu
    icon="adjustments-horizontal"
    label="Filter"
    items={[
      { label: "Ungelesen", icon: "mail", onClick: () => (window.__k2HeadOpened = "unread") },
      { label: "Mit Anhang", icon: "paperclip", onClick: () => (window.__k2HeadOpened = "attached") },
    ]}
  />
);

// a list's head stands over the workspace; a folder's over its pane, which holds its toolbar too
const head = () => (
  <Bar
    start={
      kind === "bare" ? undefined : kind === "quiet" || kind === "linked" ? (
        <Text muted href={kind === "linked" ? "#gruppen" : undefined}>
          12 Gruppen
        </Text>
      ) : kind === "folder" ? (
        <Path label="Ordner" items={[{ label: "Werkstatt", href: "#werkstatt" }, { label: "Küche Lindqvist" }]} />
      ) : (
        <Path label="Gustav" items={[{ label: kind === "chat" ? "Angebot Küche Lindqvist" : "Meine Apps & Automationen" }]} />
      )
    }
    end={
      <>
        {kind === "headfilter" ? (
          <HeadSearch label="Chats durchsuchen" end={filterMenu()} />
        ) : (
          <Input
            type="search"
            icon="search"
            label="Chats durchsuchen"
            placeholder="Chats durchsuchen"
            onKeyDown={(event) => {
              if (event.key === "Enter") window.__k2Searched = (event.currentTarget as HTMLInputElement).value;
            }}
            end={kind === "filter" ? filterMenu() : undefined}
          />
        )}
        {kind === "chat" || kind === "bare" ? (
          <Menu
            label="Aktionen des Chats"
            items={[{ label: "In diesem Chat", icon: "layout-list", onClick: () => (window.__k2HeadOpened = "context") }]}
          />
        ) : null}
        {kind !== "bare" &&
        kind !== "quiet" &&
        kind !== "linked" &&
        kind !== "folder" &&
        kind !== "wide" &&
        kind !== "filter" &&
        kind !== "headfilter" ? (
          <Button variant="primary" icon="plus" floats={kind === "list" || kind === "nofab"}>
            Neuer Chat
          </Button>
        ) : null}
      </>
    }
  />
);

render(
  () => (
    <Workspace
      head={kind === "folder" ? undefined : head()}
      primary={kind === "list" || kind === "twin" ? { label: "Neuer Chat", icon: "plus" } : undefined}
    >
      {kind === "detail" ? (
        <Pane.Split>
          <Pane label="Liste" width={{ min: 280, default: 360 }}>
            <Text>Die Liste.</Text>
          </Pane>
          <Pane
            label="Angebot Küche Lindqvist"
            detail
            back={{ label: "Liste", href: "#liste" }}
            head={
              <Bar
                start={<Text>Angebot Küche Lindqvist</Text>}
                end={<Button variant="ghost" icon="x" label="Schließen" href="#liste" closes />}
              />
            }
          >
            <Text>Das offene Angebot.</Text>
          </Pane>
        </Pane.Split>
      ) : (
        <Pane
          label="Inhalt"
          head={kind === "folder" ? head() : undefined}
          status={
            kind === "folder" ? (
              <FilterBar
                query={folderQuery}
                state={folderQuery.reset()}
                onChange={() => {}}
                results="13 Einträge · 182 MB"
                end={<ListOrder query={folderQuery} state={folderQuery.reset()} onChange={() => {}} />}
                display={[
                  {
                    title: "Darstellung",
                    items: [
                      { label: "Liste", value: "list", icon: "list" },
                      { label: "Raster", value: "grid", icon: "layout-grid" },
                    ],
                    choice: "list",
                    onChoose: () => {},
                  },
                ]}
              />
            ) : undefined
          }
          wideOnly={kind === "wide" ? { title: "Am Computer", text: "Auf dem Telefon liest du nur." } : undefined}
        >
          <Text>Die erste Zeile des Inhalts.</Text>
          {kind === "wide" ? (
            <Button variant="primary" icon="plus">
              Neue Regel
            </Button>
          ) : null}
        </Pane>
      )}
    </Workspace>
  ),
  document.getElementById("root")!,
);
window.__k2Mounted = true;
