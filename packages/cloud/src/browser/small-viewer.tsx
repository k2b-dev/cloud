import { i18n } from "@k2b/stdlib";
import { lightboxRenderers, useLocale } from "@k2b/ui";
import { Button, Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { type Accessor, createSignal, onCleanup, onMount, Show } from "solid-js";

/** A selection rests this long before its file is read, so going through a folder with the arrow keys reads nothing. */
const SETTLE_MS = 150;

/** One file as the Lightbox shows it in place, once its selection rests. */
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

/** Put Expand in the surrounding head and Preview in its body. Keep one stable item per file revision. */
export function createSmallViewer(item: Accessor<LightboxItem | undefined>, settleMs?: number) {
  const locale = useLocale();
  const [large, setLarge] = createSignal<LightboxItem>();
  let page = 1;
  const open = () => {
    const current = item();
    if (current) setLarge({ ...current, page });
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
    <Show keyed when={item()}>
      {(current) => {
        page = current.page ?? 1;
        onCleanup(() => setLarge(undefined));
        return (
          <>
            <SmallViewer
              item={current}
              settleMs={settleMs}
              onOpen={open}
              onPageChange={(value) => {
                page = value;
              }}
            />
            <Show when={large()}>
              {(shown) => (
                <Lightbox
                  items={[shown()]}
                  index={0}
                  onIndexChange={() => {}}
                  onClose={() => setLarge(undefined)}
                  renderers={lightboxRenderers}
                />
              )}
            </Show>
          </>
        );
      }}
    </Show>
  );
  return { Expand, Preview };
}
