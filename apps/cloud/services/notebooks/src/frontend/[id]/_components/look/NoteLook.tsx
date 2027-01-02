import { importOnDemand } from "@k2b/cloud/browser/reload";
import { useLocale } from "@k2b/ui";
import { type Component, createEffect, createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import { parseNoteIcon } from "../../../../lib/note-appearance";
import { buildAttachmentContentUrl } from "../../../lib/editor/attachment-url";
import { noteLookMessages } from "./messages";
import type { LookPickersProps } from "./NoteLookPickers";
import type { NoteAboveLink } from "./note-above";
import type { LookPicker, NoteLookStore } from "./note-look";
import { NOTE_LOOK_BUTTON, type NoteOffer } from "./title-offers";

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

/** Whether the page shows this button: on a phone the offers and the cover's button do not stand there. */
const stands = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && element.getClientRects().length > 0;

/**
 * What stands above the note's title, outside the text (note-look.port.css): the way to the note above, the cover and the
 * symbol. The server draws it in the first HTML, so nothing moves when the editor mounts; the pickers load when one
 * opens. What a note does not have yet is offered behind its title (`titleOffersHtml`), which is a part of the text's
 * markup: this component answers those buttons, too. Readers see the look without any button. Without a symbol, a cover
 * and a note above, nothing stands here but the room above the title.
 */
export default function NoteLookHead(props: {
  store: NoteLookStore;
  canEdit: boolean;
  /** The way to the note one level up. */
  above?: NoteAboveLink | null;
  /** The note's surface: the offers behind the title stand in it, and its text is drawn anew while the page lives. */
  surface?: () => HTMLElement | undefined;
  /** The editor could not load: the look stays, but takes no press. */
  unavailable?: boolean;
  /** Starts the first property of a note without any; then its rows offer the next. */
  onAddProperty?: (from: HTMLElement) => void;
  me: string;
}) {
  const locale = useLocale();
  const t = () => noteLookMessages.resolve([locale()]).t;
  const symbol = () => parseNoteIcon(props.store.look().icon);
  const cover = () => props.store.look().cover;
  const [Pickers, setPickers] = createSignal<Component<LookPickersProps>>();
  const id = createUniqueId();
  let opener: HTMLElement | null = null;

  /** The one button that now opens this picker: behind the title, or what the note shows already. */
  const buttonOf = (picker: LookPicker) => props.surface?.()?.querySelector<HTMLElement>(`[${NOTE_LOOK_BUTTON}="${picker}"]`);
  /**
   * Where the open picker stands. The button of a press from before the editor went away with the first view, and the
   * bar's "⋯" has none: then the one that the page shows now, if it shows one.
   */
  const openedFrom = (picker: LookPicker): HTMLElement | null => {
    if (stands(opener)) return opener;
    const button = buttonOf(picker);
    opener = stands(button) ? button : (document.activeElement as HTMLElement | null);
    return opener;
  };
  const open = (picker: LookPicker, from: HTMLElement) => {
    opener = from;
    props.store.setPicker(props.store.picker() === picker ? null : picker);
  };
  const close = () => {
    const picker = props.store.picker();
    const from = opener;
    opener = null;
    props.store.setPicker(null);
    // The focus goes back where the picker came from. A pick that took its offer away hands it to what now changes the
    // same, and a removal hands it to the offer that came back.
    queueMicrotask(() => {
      const back = stands(from) ? from : picker && buttonOf(picker);
      if (stands(back)) back.focus({ preventScroll: true });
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
  onMount(() => {
    onCleanup(props.store.claim(id));
    const surface = props.surface?.();
    if (!surface) return;
    const onClick = (event: MouseEvent) => {
      const offer = (event.target as Element).closest<HTMLElement>(`.nb-offers [${NOTE_LOOK_BUTTON}]`);
      if (!offer || !props.store.owns(id)) return;
      event.preventDefault();
      event.stopPropagation();
      const name = offer.getAttribute(NOTE_LOOK_BUTTON) as NoteOffer;
      if (name === "property") props.onAddProperty?.(offer);
      else open(name, offer);
    };
    surface.addEventListener("click", onClick, true);
    onCleanup(() => surface.removeEventListener("click", onClick, true));
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a press on the look stays with it (the note's surface moves a missed press into the text); its buttons take the keys.
    <div
      class="nb-look"
      inert={props.unavailable}
      data-cover={cover() ? "" : undefined}
      data-symbol={symbol() ? "" : undefined}
      data-above={props.above ? "" : undefined}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <Show when={props.above}>
        {(above) => (
          <a class="nb-above" href={above().href} aria-label={above().label}>
            <NoteSymbolGlyph icon={above().icon} fallback="ti ti-file-text" />
            <span>{above().title}</span>
          </a>
        )}
      </Show>
      <Show when={cover()}>
        {(shown) => (
          <div class="nb-cover-wrap">
            <NoteCoverBand notebookId={props.store.notebookId} cover={shown()} />
            <Show when={props.canEdit}>
              <button
                type="button"
                class="nb-cover-act"
                data-nb-look="cover"
                aria-haspopup="dialog"
                aria-expanded={props.store.picker() === "cover"}
                onClick={(event) => open("cover", event.currentTarget)}
              >
                <i class="ti ti-photo" aria-hidden="true" />
                {t().changeCover}
              </button>
            </Show>
          </div>
        )}
      </Show>
      <div class="nb-look-col">
        <Show when={symbol()}>
          {(shown) =>
            props.canEdit ? (
              <button
                type="button"
                class="nb-pageicon"
                data-kind={shown().kind}
                data-nb-look="symbol"
                aria-label={t().changeSymbol}
                aria-haspopup="dialog"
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
      </div>
      <Show when={props.canEdit && props.store.owns(id) && props.store.picker() && Pickers()}>
        {(Loaded) => {
          const Panel = Loaded();
          return (
            <Panel
              store={props.store}
              picker={props.store.picker()!}
              me={props.me}
              opener={() => openedFrom(props.store.picker()!)}
              onClose={close}
            />
          );
        }}
      </Show>
    </div>
  );
}
