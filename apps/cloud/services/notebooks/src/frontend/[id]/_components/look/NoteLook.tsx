import { importOnDemand } from "@k2b/cloud/browser/reload";
import { useLocale } from "@k2b/ui";
import { type Component, createEffect, createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import { parseNoteIcon } from "../../../../lib/note-appearance";
import { buildAttachmentContentUrl } from "../../../lib/editor/attachment-url";
import { noteLookMessages } from "./messages";
import type { LookPickersProps } from "./NoteLookPickers";
import type { LookPicker, NoteLookStore } from "./note-look";

/** The note's symbol as the page draws it: an emoji as text, a Tabler sign as its glyph. */
export function NoteSymbolGlyph(props: { icon: string | null | undefined; fallback?: string }) {
  const symbol = () => parseNoteIcon(props.icon);
  return (
    <Show when={symbol()} keyed fallback={props.fallback ? <i class={props.fallback} /> : null}>
      {(shown) => (shown.kind === "emoji" ? <span class="nb-emoji">{shown.emoji}</span> : <i class={`ti ti-${shown.name}`} />)}
    </Show>
  );
}

/** The cover band's picture: a palette tone by key, or an image attachment drawn as decoration. */
export function NoteCoverBand(props: { notebookId: string; cover: { kind: string; value: string } }) {
  return (
    <div class="nb-cover" data-kind={props.cover.kind} data-value={props.cover.kind === "image" ? undefined : props.cover.value}>
      <Show when={props.cover.kind === "image"}>
        <img class="nb-cover-img" alt="" src={buildAttachmentContentUrl(props.notebookId, props.cover.value)} />
      </Show>
    </div>
  );
}

/**
 * The note's symbol and cover above its title, outside the text (ported from cloud-dev/notebooks-editor-pill v4,
 * section 5, note-look.port.css). The server draws it in the first HTML, so nothing moves when the editor mounts; the
 * pickers load when one opens. Writers get the two offers in a row of their own, which is always there and invisible at
 * rest, so a pointer over the title moves nothing; on a phone the offers live in the bar's "⋯". Readers see the look
 * without any offer, and its row stays as empty room, so the title stands where Bearbeiten and Book have it.
 */
export default function NoteLookHead(props: {
  store: NoteLookStore;
  canEdit: boolean;
  /** The editor could not load: the offers keep their room but take no press. */
  unavailable?: boolean;
  /** Starts the first property of a note without any; then its rows offer the next. */
  onAddProperty?: (from: HTMLElement) => void;
  me: string;
}) {
  const locale = useLocale();
  const t = () => noteLookMessages.resolve([locale()]).t;
  const symbol = () => parseNoteIcon(props.store.look().icon);
  const cover = () => props.store.look().cover;
  /** A note with a symbol and a cover has no row of offers, and "+" in the bar starts its first property. */
  const offers = () => props.canEdit && (!symbol() || !cover());
  const [Pickers, setPickers] = createSignal<Component<LookPickersProps>>();
  const id = createUniqueId();
  let root: HTMLDivElement | undefined;
  let opener: HTMLElement | null = null;

  const open = (picker: LookPicker, from: HTMLElement) => {
    opener = from;
    props.store.setPicker(props.store.picker() === picker ? null : picker);
  };
  const close = () => {
    const picker = props.store.picker();
    const from = opener;
    opener = null;
    props.store.setPicker(null);
    // The focus goes back where the picker came from. A pick that took its offer away (the offer shows only while
    // there is nothing to change) hands it to what now changes the same: the symbol, or the cover's first button.
    queueMicrotask(() => {
      const same = picker === "symbol" ? ".nb-pageicon" : ".nb-cover-act button";
      const back = from?.isConnected ? from : (root?.querySelector<HTMLElement>(same) ?? root?.querySelector<HTMLElement>(".nb-offer"));
      back?.focus({ preventScroll: true });
    });
  };
  createEffect(() => {
    if (!props.store.picker() || !props.store.owns(id) || Pickers()) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    void importOnDemand(() => import("./NoteLookPickers")).then((module) => {
      if (!active) return;
      if (module) setPickers(() => module.default);
      else close();
    });
  });
  // a picker opened from the phone's "⋯" starts from the note's place, not from an offer
  createEffect(() => {
    if (props.store.picker() && !opener) opener = (document.activeElement as HTMLElement | null) ?? null;
  });
  onMount(() => onCleanup(props.store.claim(id)));

  // The look always stands, also for a reader without symbol or cover: its row keeps the title's place in every view.
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a press on the look stays with it (the note's surface moves a missed press into the text); its buttons take the keys.
    <div
      ref={root}
      class="nb-look"
      inert={props.unavailable}
      data-cover={cover() ? "" : undefined}
      data-symbol={symbol() ? "" : undefined}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <Show when={cover()}>
        {(shown) => (
          // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: on touch, where the cover's buttons hide, a tap on the band opens the picker; keys use the buttons.
          <div
            class="nb-cover-wrap"
            onClick={(event) => {
              // a touch screen has no pointer over the cover, so its buttons stay hidden: a tap on the band opens the
              // picker, as the entry of the bar's "⋯" does
              if (!props.canEdit || (event.target as Element).closest("button") || !matchMedia("(pointer: coarse)").matches) return;
              open("cover", event.currentTarget);
            }}
          >
            <NoteCoverBand notebookId={props.store.notebookId} cover={shown()} />
            <Show when={props.canEdit}>
              <div class="nb-cover-act">
                <button type="button" onClick={(event) => open("cover", event.currentTarget)}>
                  <i class="ti ti-photo" aria-hidden="true" />
                  {t().changeCover}
                </button>
                <button type="button" onClick={() => void props.store.save({ cover: null })}>
                  <i class="ti ti-trash" aria-hidden="true" />
                  {t().remove}
                </button>
              </div>
            </Show>
          </div>
        )}
      </Show>
      <div class="nb-look-col">
        {/* The offers' row stands also for a reader, empty: the title keeps its place in every view. */}
        <Show when={!offers() && (!symbol() || !cover())}>
          <div class="nb-offers" aria-hidden="true" />
        </Show>
        <Show when={offers()}>
          <div class="nb-offers">
            <Show when={!symbol()}>
              <button type="button" class="nb-offer" onClick={(event) => open("symbol", event.currentTarget)}>
                <i class="ti ti-mood-smile" aria-hidden="true" />
                {t().addSymbol}
              </button>
            </Show>
            <Show when={!cover()}>
              <button type="button" class="nb-offer" onClick={(event) => open("cover", event.currentTarget)}>
                <i class="ti ti-photo" aria-hidden="true" />
                {t().addCover}
              </button>
            </Show>
            <Show when={props.onAddProperty}>
              {(add) => (
                <button type="button" class="nb-offer" onClick={(event) => add()(event.currentTarget)}>
                  <i class="ti ti-list-details" aria-hidden="true" />
                  {t().addProperty}
                </button>
              )}
            </Show>
          </div>
        </Show>
        <Show when={symbol()}>
          {(shown) =>
            props.canEdit ? (
              <button
                type="button"
                class="nb-pageicon"
                data-kind={shown().kind}
                aria-label={t().changeSymbol}
                aria-expanded={props.store.picker() === "symbol"}
                onClick={(event) => open("symbol", event.currentTarget)}
              >
                <NoteSymbolGlyph icon={props.store.look().icon} />
              </button>
            ) : (
              <span class="nb-pageicon" data-kind={shown().kind} aria-hidden="true">
                <NoteSymbolGlyph icon={props.store.look().icon} />
              </span>
            )
          }
        </Show>
        <Show when={props.canEdit && props.store.owns(id) && props.store.picker() && Pickers()}>
          {(Loaded) => {
            const Panel = Loaded();
            return <Panel store={props.store} picker={props.store.picker()!} me={props.me} opener={() => opener} onClose={close} />;
          }}
        </Show>
      </div>
    </div>
  );
}
