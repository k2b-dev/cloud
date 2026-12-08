// Recipe: an own drawing that loads in its own shape. The inbox of a shared folder is a port's markup in a `Canvas`:
// each entry has a 32 px sign, its name, a quiet line of who sent it and when, and its size at the end. While a later
// load replaces the entries (another folder, a retry), each place of an entry holds a placeholder of its own size:
// `Loading.Lead` for the sign, `Loading.Text` for each line of words, in the font of its place. The rows keep their
// height, and the first bar says "loading" once. A list of `Row`s loads with `Loading`, a `Table` with `loading`.
import { Bar, Canvas, Icon, Loading, Pane, Text, Workspace } from "@k2b/ui/v2";
import { For, Show } from "solid-js";

type Entry = { name: string; icon: string; from: string; size: string };

const entries: Entry[] = [
  { name: "Lieferschein 2611-0042.pdf", icon: "file-type-pdf", from: "Lena Hoffmann · heute, 11:53", size: "214 KB" },
  { name: "Fotos Rampe 3", icon: "folder", from: "Nora Weber · heute, 09:20", size: "12 Dateien" },
  { name: "Angebot Holzhandel Brandt.docx", icon: "file-text", from: "Jonas Keller · gestern", size: "48 KB" },
  { name: "Inventur November.xlsx", icon: "table", from: "Mira Solberg · 2. Dez.", size: "1,2 MB" },
];

type Props = { loading?: boolean };

export default function SharedInbox(props: Props) {
  return (
    <Workspace head={<Bar start={<Text type="body">Eingang · Werkstatt Nord</Text>} />}>
      <Pane label="Eingang">
        <Canvas label="Eingegangene Dateien" height="fill">
          <style>{`
            .inbox { list-style: none; margin: 0; padding: 0; }
            .inbox li { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; column-gap: 12px;
              min-height: 56px; padding: 8px 16px; box-sizing: border-box; border-top: 1px solid var(--k2-line-subtle); }
            .inbox li:first-child { border-top: 0; }
            .inbox .sign { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px;
              background: var(--k2-n100); color: var(--k2-n600); font-size: 18px; }
            .inbox .words { display: flex; flex-direction: column; min-width: 0; }
            .inbox .name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .inbox .from, .inbox .size { font-size: 12px; color: var(--k2-muted); white-space: nowrap; }
            .inbox .size { display: flex; justify-content: flex-end; width: 64px; }
          `}</style>
          <ul class="inbox" data-v2="Inbox">
            <For each={entries}>
              {(entry, index) => (
                <li>
                  <Show
                    when={!props.loading}
                    fallback={
                      <>
                        <span class="sign">
                          <Loading.Lead />
                        </span>
                        <span class="words">
                          <Loading.Text said={index() === 0} />
                          <span class="from">
                            <Loading.Text width="45%" />
                          </span>
                        </span>
                        <span class="size">
                          <Loading.Text width={40} />
                        </span>
                      </>
                    }
                  >
                    <span class="sign">
                      <Icon name={entry.icon} />
                    </span>
                    <span class="words">
                      <span class="name">{entry.name}</span>
                      <span class="from">{entry.from}</span>
                    </span>
                    <span class="size">{entry.size}</span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Canvas>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  // another folder is on its way: each entry keeps its place and height, a placeholder in each of its places
  loading: () => <SharedInbox loading />,
};
