import { chooseFiles } from "@k2b/cloud/browser/files";
import { isComposingKey } from "@k2b/stdlib/browser";
import { EmojiPicker, Placeholder, useLocale } from "@k2b/ui";
import { createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import { COVER_SWATCHES, emojiIcon, type NoteCover, parseNoteIcon, signIcon } from "../../../../lib/note-appearance";
import { searchTablerNames } from "../../../../lib/tabler-signs";
import { buildAttachmentContentUrl } from "../../../lib/editor/attachment-url";
import { MAX_ATTACHMENT_SIZE_BYTES, maybeShrinkOversizeImage, uploadFile } from "../editor/attachments-client";
import { noteLookMessages } from "./messages";
import { type LookPicker, type NoteLookStore, recentSymbols } from "./note-look";
import { PickerRemove, PickerSearch, PickerTabs } from "./picker-controls";

export type LookPickersProps = {
  store: NoteLookStore;
  picker: LookPicker;
  me: string;
  opener: () => HTMLElement | null;
  onClose: () => void;
};

/** Signs per row; the arrow keys move by rows of this length. */
const COLUMNS = 9;
/** The full list renders in blocks the browser lays out only while in view. */
const BLOCK = COLUMNS * 10;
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

/**
 * The sign tab: a search, the person's recent signs, then every Tabler sign Cloud ships. The focus stays in the search
 * field; the arrow keys move through the grid and Enter takes the sign, as in the emoji picker beside it.
 */
function SignGrid(props: { current: string | null; recent: readonly string[]; onPick: (name: string) => void; onClose: () => void }) {
  const locale = useLocale();
  const t = () => noteLookMessages.resolve([locale()]).t;
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(-1);
  let input: HTMLInputElement | undefined;
  const recent = () => (query().trim() ? [] : props.recent);
  const all = createMemo(() => searchTablerNames(query()));
  const items = createMemo(() => [...recent(), ...all()]);
  const blocks = createMemo(() => {
    const list = all();
    return Array.from({ length: Math.ceil(list.length / BLOCK) }, (_, block) => list.slice(block * BLOCK, (block + 1) * BLOCK));
  });
  const optionId = (index: number) => `${id}-${index}`;
  const moveTo = (index: number) => {
    setActive(index);
    input?.setAttribute("aria-activedescendant", index >= 0 ? optionId(index) : "");
    document.getElementById(optionId(index))?.scrollIntoView({ block: "nearest" });
  };
  const sizes = () => [recent().length, all().length];
  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event)) return;
    if (event.key === "Enter") {
      const name = items()[active()];
      if (name) {
        event.preventDefault();
        props.onPick(name);
      }
      return;
    }
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    // the recent row and the full list are grids of their own, each starting a new row
    const [first, rest] = sizes() as [number, number];
    const index = active();
    if (index < 0) return moveTo(0);
    if (index < first) {
      const step = gridStep(index, first, COLUMNS, event.key);
      if (step === index && event.key === "ArrowDown" && rest > 0) return moveTo(first + Math.min(index % COLUMNS, rest - 1));
      return moveTo(step);
    }
    const step = gridStep(index - first, rest, COLUMNS, event.key);
    if (step === index - first && event.key === "ArrowUp" && first > 0)
      return moveTo(Math.min(Math.floor((first - 1) / COLUMNS) * COLUMNS + ((index - first) % COLUMNS), first - 1));
    moveTo(first + step);
  };
  onMount(() => queueMicrotask(() => input?.focus({ preventScroll: true })));
  const option = (name: string, index: () => number) => (
    <span
      id={optionId(index())}
      role="option"
      class="nb-sign-opt"
      aria-label={name.replace(/-/g, " ")}
      title={name}
      data-name={name}
      aria-selected={active() === index() ? "true" : "false"}
      data-current={props.current === name ? "" : undefined}
    >
      <i class={`ti ti-${name}`} aria-hidden="true" />
    </span>
  );
  return (
    <div class="nb-signs">
      <div class="nb-pick-search">
        <PickerSearch
          label={t().search}
          value={query()}
          listId={`${id}-list`}
          ref={(element) => {
            input = element;
          }}
          onInput={(value) => {
            setQuery(value);
            moveTo(-1);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query()) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
              return;
            }
            onKeyDown(event);
          }}
        />
      </div>
      <div class="nb-pick-scroll">
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the search field takes the keys and names the active sign (aria-activedescendant), as in the emoji picker. */}
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={t().signs}
          // the focus stays in the search field, where the keys work; a press on a sign takes it
          onMouseDown={(event) => {
            if ((event.target as Element).closest("[role=option]")) event.preventDefault();
          }}
          onClick={(event) => {
            const name = (event.target as Element).closest<HTMLElement>("[role=option]")?.dataset.name;
            if (name) props.onPick(name);
          }}
        >
          <Show when={recent().length > 0}>
            <div role="group" aria-label={t().recent}>
              <h6 aria-hidden="true">{t().recent}</h6>
              <div class="nb-egrid nb-signgrid">
                <For each={recent()}>{(name, index) => option(name, index)}</For>
              </div>
            </div>
          </Show>
          <div role="group" aria-label={t().allSigns}>
            <Show when={recent().length > 0}>
              <h6 aria-hidden="true">{t().allSigns}</h6>
            </Show>
            <For each={blocks()}>
              {(block, blockIndex) => (
                <div class="nb-egrid nb-signgrid nb-signblock" style={{ "--nb-rows": String(Math.ceil(block.length / COLUMNS)) }}>
                  <For each={block}>{(name, index) => option(name, () => recent().length + blockIndex() * BLOCK + index())}</For>
                </div>
              )}
            </For>
          </div>
        </div>
        <Show when={all().length === 0}>
          <div role="status">
            <Placeholder state="no-results" variant="inline" description={t().noSigns} />
          </div>
        </Show>
      </div>
    </div>
  );
}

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
  const [tab, setTab] = createSignal<"emoji" | "signs" | "colors" | "images">(
    props.picker === "symbol" ? (symbol()?.kind === "sign" ? "signs" : "emoji") : look().cover?.kind === "image" ? "images" : "colors",
  );
  const [place, setPlace] = createSignal<{ top: number; left: number }>({ top: 0, left: 0 });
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
    // under the control that opened it, inside the note's column, never past its edge
    const host = panel?.offsetParent as HTMLElement | null;
    const from = props.opener();
    if (host && from && host.contains(from)) {
      const box = from.getBoundingClientRect();
      const frame = host.getBoundingClientRect();
      const width = Math.min(PANEL_WIDTH, frame.width);
      const left = props.picker === "cover" && from.closest(".nb-cover-act") ? box.right - frame.left - width : box.left - frame.left;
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
      style={{ "--nb-pick-top": `${place().top}px`, "--nb-pick-left": `${place().left}px` }}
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
          <SignGrid
            current={symbol()?.kind === "sign" ? (symbol() as { name: string }).name : null}
            recent={signs.read()}
            onPick={(name) => pickSymbol(signIcon(name))}
            onClose={props.onClose}
          />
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
