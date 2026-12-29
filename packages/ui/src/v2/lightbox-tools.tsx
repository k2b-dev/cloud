import { isComposingKey } from "@k2b/stdlib/browser";
import { type JSX, Show } from "solid-js";
import { Button } from "./button";
import { type LightboxMessages, useLightboxMessages } from "./lightbox-frame-messages";
import { useKeyTips } from "./lightbox-keys";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_CHOICES } from "./lightbox-zoom";
import { ActionMenu, type MenuEntry } from "./menu";
import { tipText } from "./tips";

/** What a person can change in the view of a picture or of pages. */
export type LightboxView = {
  zoom: () => number;
  zoomTo: (value: number) => void;
  zoomBy: (direction: 1 | -1) => void;
  fit: (mode: "width" | "page") => void;
  turn: () => void;
};

/** Both fits and the offered scales: the one the file has now carries the tick, none does between two of them. */
export const scaleEntries = (t: LightboxMessages, view: LightboxView): MenuEntry[] => [
  { label: t.whole, icon: "arrows-minimize", onClick: () => view.fit("page") },
  { label: t.width, icon: "arrows-horizontal", onClick: () => view.fit("width") },
  {
    title: "",
    choice: String(ZOOM_CHOICES.find((value) => Math.abs(view.zoom() * 100 - value) < 0.1) ?? ""),
    onChoose: (value) => view.zoomTo(Number(value) / 100),
    items: ZOOM_CHOICES.map((value) => ({ label: t.percent({ value }), icon: "zoom", value: String(value) })),
  },
];

/** The page, the scale, the fit and the turn. They have their place while the file loads, so nothing moves when they appear. */
export const LightboxTools = (props: {
  ref: (tools: HTMLDivElement) => void;
  view: LightboxView;
  ready: boolean;
  /** For a file with pages: how many there are, 0 while nobody knows, the shown one from 0, and both in words. */
  pages?: { count: number; current: number; label: string; onJump: (page: number) => void };
  /** The fit with a button of its own; the other one stands in the menu of the scale. */
  fit: "width" | "page";
  /** A bar over the file, not a part of the head. */
  floating: boolean;
  /** The focus goes there from the field of the page. */
  onLeave: () => void;
}): JSX.Element => {
  const t = useLightboxMessages();
  const { tip } = useKeyTips();
  return (
    <div
      ref={props.ref}
      class="k2-lightbox-tools"
      classList={{ "k2b-overlay-surface": props.floating }}
      data-k2-part="Lightbox.Tools"
      data-ready={props.ready ? "" : undefined}
      role="group"
      aria-label={t().view}
    >
      <Show when={props.pages}>
        {(pages) => (
          <>
            <span class="k2-lightbox-page" aria-live="polite">
              {pages().count ? pages().label : ""}
            </span>
            <input
              class="k2-lightbox-jump"
              aria-label={t().goPage}
              inputmode="numeric"
              value={pages().current + 1}
              style={{ width: `${Math.max(32, 13 + String(pages().count).length * 9)}px` }}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (isComposingKey(e)) return;
                if (e.key === "Enter") pages().onJump(Number(e.currentTarget.value) - 1);
                else if (e.key !== "Escape") return;
                // Escape leaves the field first; the next one closes
                e.preventDefault();
                e.currentTarget.blur();
                props.onLeave();
              }}
              onBlur={(e) => {
                e.currentTarget.value = String(pages().current + 1);
              }}
            />
            <span class="k2-lightbox-total">/ {pages().count}</span>
            <span class="k2-lightbox-separator" aria-hidden="true" />
          </>
        )}
      </Show>
      <Button
        variant="ghost"
        icon="minus"
        label={t().zoomOut}
        tip={tip(t().zoomOut, "−")}
        disabled={props.view.zoom() <= MIN_ZOOM}
        onClick={() => props.view.zoomBy(-1)}
      />
      <div class="k2-lightbox-scale">
        <ActionMenu variant="ghost" name={t().scale} title={t().scale} items={scaleEntries(t(), props.view)}>
          <span class="k2-lightbox-percent" aria-live="polite">
            {props.ready ? t().percent({ value: Math.round(props.view.zoom() * 100) }) : ""}
          </span>
        </ActionMenu>
      </div>
      <Button
        variant="ghost"
        icon="plus"
        label={t().zoomIn}
        tip={tip(t().zoomIn, "+")}
        disabled={props.view.zoom() >= MAX_ZOOM}
        onClick={() => props.view.zoomBy(1)}
      />
      <span class="k2-lightbox-separator" aria-hidden="true" />
      <span class="k2-lightbox-fit">
        <Button
          variant="ghost"
          icon={props.fit === "width" ? "arrows-horizontal" : "maximize"}
          label={props.fit === "width" ? t().width : t().whole}
          onClick={() => props.view.fit(props.fit)}
        />
      </span>
      <Button variant="ghost" icon="rotate-clockwise" label={t().rotate} tip={tip(t().rotate, "R")} onClick={() => props.view.turn()} />
    </div>
  );
};

/** The open sheet of a workbook. Its button lists all of them with their rows; a single sheet is a name alone. */
export const LightboxSheetTools = (props: { name: string; entries: readonly MenuEntry[] }): JSX.Element => {
  const t = useLightboxMessages();
  return (
    <div class="k2-lightbox-tools k2b-overlay-surface" data-k2-part="Lightbox.Tools" data-ready="" role="group" aria-label={t().view}>
      <div class="k2-lightbox-sheet-name">
        <Show when={props.entries.length > 0} fallback={<span data-k2-tip={tipText(props.name)}>{props.name}</span>}>
          <ActionMenu variant="ghost" name={t().sheets} title={`${t().sheets}: ${props.name}`} items={props.entries}>
            <b>{props.name}</b>
          </ActionMenu>
        </Show>
      </div>
    </div>
  );
};
