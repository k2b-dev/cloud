import { chooseFiles } from "@k2b/cloud/browser/files";
import { EmojiPicker, Placeholder, useLocale } from "@k2b/ui";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { COVER_SWATCHES, emojiIcon, type NoteCover, parseNoteIcon, signIcon } from "../../../../lib/note-appearance";
import { buildAttachmentContentUrl } from "../../../lib/editor/attachment-url";
import { MAX_ATTACHMENT_SIZE_BYTES, maybeShrinkOversizeImage, uploadFile } from "../editor/attachments-client";
import { noteLookMessages } from "./messages";
import { type LookPicker, type NoteLookStore, recentSymbols } from "./note-look";
import { PickerRemove, PickerTabs, SignPicker } from "./picker-controls";
import { NOTE_LOOK_BUTTON } from "./title-offers";

export type LookPickersProps = {
  store: NoteLookStore;
  picker: LookPicker;
  me: string;
  opener: () => HTMLElement | null;
  onClose: () => void;
};

const PANEL_WIDTH = 352;

type Messages = ReturnType<typeof noteLookMessages.resolve>["t"];

const swatchName = (t: Messages, cover: NoteCover) =>
  ({
    app: t.swatchApp,
    sky: t.swatchSky,
    green: t.swatchGreen,
    rose: t.swatchRose,
    gray: t.swatchGray,
    violet: t.swatchViolet,
    amber: t.swatchAmber,
    night: t.swatchNight,
  })[cover.value] ?? cover.value;

/** Where an arrow key moves in a grid of `columns`, from `index` of `total`. */
export const gridStep = (index: number, total: number, columns: number, key: string): number => {
  if (total === 0) return -1;
  if (index < 0) return 0;
  const next =
    key === "ArrowRight"
      ? index + 1
      : key === "ArrowLeft"
        ? index - 1
        : key === "ArrowDown"
          ? index + columns
          : key === "ArrowUp"
            ? index - columns
            : index;
  return next < 0 || next >= total ? index : next;
};

/** Swatches or image thumbnails as one grid of buttons; the arrow keys move the focus between them. */
function ChoiceGrid(props: { class: string; columns: number; label: string; children: unknown }) {
  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || !["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    buttons[gridStep(index, buttons.length, props.columns, event.key)]?.focus();
  };
  return (
    <div class={props.class} role="group" aria-label={props.label} onKeyDown={onKeyDown}>
      {props.children as never}
    </div>
  );
}

/**
 * The symbol and cover pickers (cloud-dev/notebooks-editor-pill v4, 5e and 5f): a panel under the control that opened
 * it, a sheet on the phone. Escape and a press outside close it; the focus goes back to that control.
 */
export default function NoteLookPickers(props: LookPickersProps) {
  const locale = useLocale();
  const t = () => noteLookMessages.resolve([locale()]).t;
  const look = () => props.store.look();
  const symbol = () => parseNoteIcon(look().icon);
  const sign = () => {
    const now = symbol();
    return now?.kind === "sign" ? now.name : null;
  };
  const [tab, setTab] = createSignal<"emoji" | "signs" | "colors" | "images">(
    props.picker === "symbol" ? (symbol()?.kind === "sign" ? "signs" : "emoji") : look().cover?.kind === "image" ? "images" : "colors",
  );
  const [place, setPlace] = createSignal<{ top: number; left: number }>();
  const [uploading, setUploading] = createSignal(false);
  const [uploadError, setUploadError] = createSignal<string | null>(null);
  const emoji = recentSymbols(props.me, "emoji");
  const signs = recentSymbols(props.me, "sign");
  let panel: HTMLDivElement | undefined;

  const pickSymbol = (icon: string) => {
    const parsed = parseNoteIcon(icon);
    if (parsed?.kind === "emoji") emoji.remember(parsed.emoji);
    if (parsed?.kind === "sign") signs.remember(parsed.name);
    props.onClose();
    void props.store.save({ icon });
  };
  const pickCover = (cover: NoteCover) => {
    props.onClose();
    void props.store.save({ cover });
  };
  const remove = () => {
    props.onClose();
    void props.store.save(props.picker === "symbol" ? { icon: null } : { cover: null });
  };
  let choosing = false;
  let choice: AbortController | undefined;
  onCleanup(() => choice?.abort());
  const upload = async () => {
    choice?.abort();
    choice = new AbortController();
    const { signal } = choice;
    const note = props.store.noteId();
    const current = () => !signal.aborted && props.store.noteId() === note && props.store.picker() === "cover";
    setUploadError(null);
    try {
      choosing = true;
      const [file] = await chooseFiles({ accept: "image/*", signal });
      if (!signal.aborted) choosing = false;
      if (!file || !current()) return;
      setUploading(true);
      const sized = (await maybeShrinkOversizeImage(file)) ?? file;
      if (!current()) return;
      if (sized.size > MAX_ATTACHMENT_SIZE_BYTES) throw new Error(t().tooLarge);
      const attachment = await uploadFile(props.store.notebookId, sized, signal);
      if (!current()) return;
      props.store.addImage({ id: attachment.id, filename: attachment.filename });
      pickCover({ kind: "image", value: attachment.id });
    } catch (error) {
      if (current()) setUploadError(error instanceof Error ? error.message : t().saveFailed);
    } finally {
      if (!signal.aborted) {
        choosing = false;
        setUploading(false);
      }
    }
  };

  onMount(() => {
    // under the control that opened it, never past the note's edge; an offer stands behind the title, beside the look
    const host = panel?.offsetParent as HTMLElement | null;
    const from = props.opener();
    if (host && from?.matches(`[${NOTE_LOOK_BUTTON}]`) && from.getClientRects().length > 0) {
      const box = from.getBoundingClientRect();
      const frame = host.getBoundingClientRect();
      const width = Math.min(PANEL_WIDTH, frame.width);
      const left = props.picker === "cover" && from.matches(".nb-cover-act") ? box.right - frame.left - width : box.left - frame.left;
      setPlace({ top: box.bottom - frame.top + 6, left: Math.max(0, Math.min(left, frame.width - width)) });
    }
    if (props.picker === "cover")
      queueMicrotask(() => panel?.querySelector<HTMLElement>(".nb-swatches > button, .nb-thumbs > button, .nb-up")?.focus());
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (choosing || panel?.contains(target) || props.opener()?.contains(target)) return;
      props.store.setPicker(null);
    };
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => document.removeEventListener("pointerdown", outside, true));
  });

  const symbolTabs = () => [
    { label: t().emoji, current: tab() === "emoji", onClick: () => setTab("emoji") },
    { label: t().signs, current: tab() === "signs", onClick: () => setTab("signs") },
  ];
  const coverTabs = () => [
    { label: t().colors, current: tab() === "colors", onClick: () => setTab("colors") },
    { label: t().attachments, current: tab() === "images", onClick: () => setTab("images") },
  ];
  const isCurrent = (cover: NoteCover) => look().cover?.kind === cover.kind && look().cover?.value === cover.value;

  return (
    <div
      ref={panel}
      class="nb-pick"
      role="dialog"
      aria-label={props.picker === "symbol" ? t().chooseSymbol : t().chooseCover}
      data-picker={props.picker}
      style={place() && { "--nb-pick-top": `${place()!.top}px`, "--nb-pick-left": `${place()!.left}px` }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <div class="nb-pick-tabs">
        <PickerTabs
          items={props.picker === "symbol" ? symbolTabs() : coverTabs()}
          label={props.picker === "symbol" ? t().chooseSymbol : t().chooseCover}
        />
        <Show when={props.picker === "symbol" ? look().icon : look().cover}>
          <span class="nb-pick-rm">
            <PickerRemove label={t().remove} onClick={remove} />
          </span>
        </Show>
      </div>
      <div class="nb-pick-body">
        <Show when={tab() === "emoji"}>
          <EmojiPicker
            class="nb-emoji-picker"
            label={t().emoji}
            recent={emoji.read()}
            autofocus
            onPick={(chosen) => pickSymbol(emojiIcon(chosen))}
            onClose={props.onClose}
          />
        </Show>
        <Show when={tab() === "signs"}>
          {/* the search has the focus, as in the emoji picker beside it */}
          <div class="nb-signs" ref={(element) => queueMicrotask(() => element.querySelector("input")?.focus({ preventScroll: true }))}>
            <SignPicker current={sign()} recent={signs.read()} onPick={(name) => pickSymbol(signIcon(name))} />
          </div>
        </Show>
        <Show when={tab() === "colors"}>
          <ChoiceGrid class="nb-swatches" columns={4} label={t().colors}>
            <For each={COVER_SWATCHES}>
              {(swatch) => (
                <button
                  type="button"
                  class="nb-swatch nb-cover"
                  data-kind={swatch.kind}
                  data-value={swatch.value}
                  aria-label={swatchName(t(), swatch)}
                  title={swatchName(t(), swatch)}
                  aria-pressed={isCurrent(swatch) ? "true" : "false"}
                  onClick={() => pickCover(swatch)}
                />
              )}
            </For>
          </ChoiceGrid>
        </Show>
        <Show when={tab() === "images"}>
          <Show when={props.store.images().length > 0} fallback={<Placeholder variant="inline" description={t().noImages} />}>
            <ChoiceGrid class="nb-thumbs" columns={3} label={t().attachments}>
              <For each={props.store.images()}>
                {(image) => (
                  <button
                    type="button"
                    class="nb-thumb"
                    aria-label={image.filename}
                    title={image.filename}
                    aria-pressed={isCurrent({ kind: "image", value: image.id }) ? "true" : "false"}
                    onClick={() => pickCover({ kind: "image", value: image.id })}
                  >
                    <img alt="" src={buildAttachmentContentUrl(props.store.notebookId, image.id)} />
                  </button>
                )}
              </For>
            </ChoiceGrid>
          </Show>
        </Show>
        <Show when={props.picker === "cover"}>
          <button type="button" class="nb-up" disabled={uploading()} onClick={() => void upload()}>
            <i class={uploading() ? "ti ti-loader-2 animate-spin" : "ti ti-upload"} aria-hidden="true" />
            {uploading() ? t().uploading : t().upload}
          </button>
          <p class="nb-pick-fine" role={uploadError() ? "alert" : undefined} data-tone={uploadError() ? "bad" : undefined}>
            {uploadError() ?? t().uploadLimit}
          </p>
        </Show>
      </div>
    </div>
  );
}
