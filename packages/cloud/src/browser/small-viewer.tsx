import { i18n } from "@k2b/stdlib";
import { lightboxRenderers, useLocale } from "@k2b/ui";
import { Button, Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, mergeProps, on, onCleanup, onMount, Show } from "solid-js";

/** A selection rests this long before its file is read, so going through a folder with the arrow keys reads nothing. */
const SETTLE_MS = 150;

/** One file as the Lightbox shows it in place, once its selection rests. A newer state of the file (`stateOf`) does not wait. */
export function SmallViewer(props: {
  item: LightboxItem;
  onOpen: () => void;
  onPageChange: (page: number) => void;
  onShown?: (item: LightboxItem | undefined) => void;
  settleMs?: number;
}) {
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
        onShown={props.onShown}
      />
    </Show>
  );
}

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { expand: "Open large preview", empty: "This file is empty.", noPreview: "There is no preview for this file." },
    de: { expand: "Große Vorschau öffnen", empty: "Diese Datei ist leer.", noPreview: "Für diese Datei ist keine Vorschau verfügbar." },
  },
});

/**
 * Put Expand in the surrounding head and Preview in its body. Keep one stable item per file revision. For a file that is
 * made again while it shows, return one item per state with the same `stateOf`: both views then keep the page, the place
 * and the scale until the newer state is drawn, and the large view stays open. Expand stays in the head for all states of
 * a file, because the large view gives the focus back to it. Pass it a `reason` while there is nothing to open, such as
 * after a failure: it is switched off then and keeps the focus.
 */
export function createSmallViewer(item: Accessor<LightboxItem | undefined>, settleMs?: number) {
  const locale = useLocale();
  /** The large view while it is open: the page it opens on, and the state it starts with until that is drawn. */
  const [large, setLarge] = createSignal<{ page: number; from?: LightboxItem }>();
  let page = 1;
  /** The state drawn in the small view; a newer one can still be on its way. */
  let drawn: LightboxItem | undefined;
  let latest: LightboxItem | undefined;
  // Another file mounts the views anew; a newer state of the shown one goes to the views that stand.
  const file = createMemo((before: { first: LightboxItem } | undefined) => {
    const next = item();
    const same = next && (next === latest || (next.stateOf && next.stateOf === latest?.stateOf));
    latest = next;
    return same ? before : next && { first: next };
  });
  const open = () => {
    if (item()) setLarge({ page, from: drawn });
  };
  const canExpand = () => {
    const current = item();
    return current && current.file?.size !== 0 && (current.src || current.load || current.preview || current.content);
  };
  /** The file, once one of its states could open large. */
  const offered = createMemo((before: { first: LightboxItem } | undefined) => {
    const current = file();
    return canExpand() || before === current ? current : undefined;
  });
  const Expand = (props: { reason?: string }) => {
    const t = () => messages.resolve([locale()]).t;
    const reason = () => props.reason ?? (canExpand() ? undefined : item()?.file?.size === 0 ? t().empty : t().noPreview);
    return (
      <Show when={offered()}>
        <span class="k2-ui">
          <Button variant="ghost" icon="arrows-maximize" label={t().expand} disabled={Boolean(reason())} reason={reason()} onClick={open} />
        </span>
      </Show>
    );
  };
  const Preview = () => (
    <Show keyed when={file()}>
      {({ first }) => {
        page = first.page ?? 1;
        drawn = undefined;
        onCleanup(() => setLarge(undefined));
        const current = () => item() ?? first;
        const state = createMemo(() => large()?.from ?? current());
        const start = createMemo(() => large()?.page);
        // One stable item per state, on the page the small view showed as the large one opened: a state that is passed
        // again is the one on the stage. It is not a copy: a name or a download that changes with the state stays current.
        const paged = createMemo(
          on(start, (page) => {
            const made = new WeakMap<LightboxItem, LightboxItem>();
            return (state: LightboxItem) => {
              const item = made.get(state) ?? mergeProps(state, { page });
              made.set(state, item);
              return item;
            };
          }),
        );
        const shown = createMemo(on([paged, state], ([paged, state]) => paged(state)));
        return (
          <>
            <SmallViewer
              item={current()}
              settleMs={settleMs}
              onOpen={open}
              onPageChange={(value) => {
                page = value;
              }}
              onShown={(state) => {
                drawn = state;
              }}
            />
            <Show when={large()}>
              <Lightbox
                items={[shown()]}
                index={0}
                onIndexChange={() => {}}
                onClose={() => setLarge(undefined)}
                onShown={() => setLarge((open) => open && { page: open.page })}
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
