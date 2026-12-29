import { createSignal } from "solid-js";
import { Nav, type NavTreeNode, navTree } from "../src/v2";

// A sidebar tree that scrolls, with invented notes (nav-tree-press.browser.test.ts):
// - fourteen notes stand above "Projekte", a branch higher than the scrolling area: its row can be visible while its end is not;
// - "Archiv" has no address, so a press folds it; its children come before the rest of "Projekte";
// - every place has deeds behind "…"; a deed lands in `window.__deeds`, an opened place in `location.hash`;
// - "Vorlagen" is a second tall root, so a sticky root can cover rows (`window.__sticky()`);
// - `window.__open(key)` chooses a place from outside, `window.__more()` loads the next page of "Vorlagen".

declare global {
  interface Window {
    __deeds?: string[];
    __sticky?: () => void;
    __open?: (key: string) => void;
  }
}

const notes = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({ key: `${prefix}-${index + 1}`, label: `${prefix} ${index + 1}` }));

export function Demo() {
  const [sticky, setSticky] = createSignal(false);
  const [current, setCurrent] = createSignal<string>();
  const [loaded, setLoaded] = createSignal(12);
  if (typeof window !== "undefined") {
    window.__sticky = () => setSticky(true);
    window.__open = setCurrent;
  }
  const did = (deed: string) => () => {
    window.__deeds = [...(window.__deeds ?? []), deed];
  };
  const node = (entry: { key: string; label: string }, rest: Partial<NavTreeNode> = {}): NavTreeNode => ({
    icon: "file",
    href: `#${entry.key}`,
    menu: [{ label: "Umbenennen", icon: "pencil", onClick: did(`rename:${entry.key}`) }],
    ...entry,
    ...rest,
  });
  const items = (): NavTreeNode[] => [
    ...notes("Zettel", 14).map((entry) => node(entry)),
    node(
      { key: "projekte", label: "Projekte" },
      {
        icon: "folder",
        count: 24,
        children: [
          node(
            { key: "archiv", label: "Archiv" },
            { href: undefined, icon: "folder", children: notes("Altes", 4).map((entry) => node(entry)) },
          ),
          ...notes("Plan", 24).map((entry) => node(entry)),
        ],
      },
    ),
    node(
      { key: "vorlagen", label: "Vorlagen" },
      { icon: "folder", children: notes("Muster", loaded()).map((entry) => node(entry)), more: 40 - loaded() },
    ),
    ...notes("Ende", 6).map((entry) => node(entry)),
  ];
  return (
    <div class="k2-press-side" style={{ display: "flex", "flex-direction": "column", width: "300px", height: "440px" }}>
      <Nav
        title="Notizen"
        icon="notebook"
        groups={[
          {
            label: "Seiten",
            tree: navTree({
              label: "Seiten",
              items: items(),
              current: current(),
              stickyRoots: sticky(),
              loadMore: async () => {
                setLoaded(loaded() + 12);
              },
            }),
          },
        ]}
      />
    </div>
  );
}
