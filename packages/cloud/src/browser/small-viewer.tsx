import { i18n } from "@k2b/stdlib";
import { lightboxRenderers, useLocale } from "@k2b/ui";
import { Button, Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";

/** A selection rests this long before its file is read, so going through a folder with the arrow keys reads nothing. */
const SETTLE_MS = 150;

/** One file as the Lightbox shows it in place, once its selection rests. A newer state of the file (`stateOf`) does not wait. */
export function SmallViewer(props: { item: LightboxItem; onOpen: () => void; onPageChange: (page: number) => void; settleMs?: number }) {
  const [rested, setRested] = createSignal(false);
  onMount(() => {
    const timer = setTimeout(() => setRested(true), props.settleMs ?? SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Show when={rested()}>
      <Lightbox
        embedded
        compact
        renderers={lightboxRenderers}
        items={[props.item]}
        onOpen={props.onOpen}
        onPageChange={props.onPageChange}
      />
    </Show>
  );
}

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { expand: "Open large preview" },
    de: { expand: "Große Vorschau öffnen" },
  },
});

/**
 * Put Expand in the surrounding head and Preview in its body. Keep one stable item per file revision. For a file that is
 * made again while it shows, return one item per state with the same `stateOf`: both views then keep the page, the place
 * and the scale until the newer state is drawn, and the large view stays open.
 */
export function createSmallViewer(item: Accessor<LightboxItem | undefined>, settleMs?: number) {
  const locale = useLocale();
  /** The page the large view opens on, while it is open. */
  const [large, setLarge] = createSignal<number>();
  let page = 1;
  let latest: LightboxItem | undefined;
  // Another file mounts the views anew; a newer state of the shown one goes to the views that stand.
  const file = createMemo((before: { first: LightboxItem } | undefined) => {
    const next = item();
    const same = next && (next === latest || (next.stateOf && next.stateOf === latest?.stateOf));
    latest = next;
    return same ? before : next && { first: next };
  });
  const open = () => {
    if (item()) setLarge(page);
  };
  const canExpand = () => {
    const current = item();
    return current && current.file?.size !== 0 && (current.src || current.load || current.preview || current.content);
  };
  const Expand = () => (
    <Show when={canExpand()}>
      <span class="k2-ui">
        <Button variant="ghost" icon="arrows-maximize" label={messages.resolve([locale()]).t.expand} onClick={open} />
      </span>
    </Show>
  );
  const Preview = () => (
    <Show keyed when={file()}>
      {({ first }) => {
        page = first.page ?? 1;
        onCleanup(() => setLarge(undefined));
        const current = () => item() ?? first;
        // one stable item per state, on the page the small view showed as the large one opened
        const shown = createMemo(on([current, large], ([state, start]) => ({ ...state, page: start })));
        return (
          <>
            <SmallViewer
              item={current()}
              settleMs={settleMs}
              onOpen={open}
              onPageChange={(value) => {
                page = value;
              }}
            />
            <Show when={large()}>
              <Lightbox
                items={[shown()]}
                index={0}
                onIndexChange={() => {}}
                onClose={() => setLarge(undefined)}
                renderers={lightboxRenderers}
              />
            </Show>
          </>
        );
      }}
    </Show>
  );
  return { Expand, Preview };
}
