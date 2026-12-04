import { Link } from "@k2b/ssr/nav";
import { onCleanup, onMount } from "solid-js";
import { useLocale } from "../intl/locale";
import { Button } from "./button";
import { digitsRoom } from "./marks";
import { usePagerMessages } from "./pager-messages";
import type { OnNavigate } from "./types";

/** A place a pager leads to: an address, opened in place with `onNavigate` where the app does that. */
export type PagerTarget = { href: string; onNavigate?: OnNavigate };

/** Paging through the records of a list from one record's head (`RecordHead pager`), as Mail, Grids and Files do. */
export type RecordPager = {
  /** The record's place in the list, counted from 1: the 3 of "3 von 17". */
  index: number;
  /** How many records the list holds: the 17 of "3 von 17". */
  total: number;
  /** The list itself: "3 von 17" leads back to it. */
  list: PagerTarget;
  /** The record before this one; left out on the first record, where its button stays, disabled. */
  prev?: PagerTarget;
  /** The record after this one; left out on the last record, where its button stays, disabled. */
  next?: PagerTarget;
};

/**
 * Whether an arrow key belongs to what has the focus rather than to the page: a field, a dialog, a menu, or a part that
 * moves with arrows itself (tabs, a choice, a slider, a grid, a tree, a grip). A pager never takes it there.
 */
const ownsArrows = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return true;
  return !!target.closest(
    "dialog, [role='dialog'], [role='alertdialog'], [role='menu'], [role='menubar'], [role='listbox'], [role='tablist'], [role='radiogroup'], [role='slider'], [role='spinbutton'], [role='grid'], [role='treegrid'], [role='tree'], [role='toolbar'], [role='separator'], [role='combobox']",
  );
};

/** Whether a dialog or a menu stands open over the page, wherever the focus is. */
const overlayOpen = () =>
  [...document.querySelectorAll("dialog[open], [role='dialog'], [role='alertdialog'], [role='menu']")].some((overlay) =>
    overlay.checkVisibility(),
  );

/**
 * The pager at the end of a record's head: "‹", "3 von 17" as a link to the list, "›". On the phone only the two
 * symbols stand. ← and → page as well, but not in a field, a dialog or a menu, not with a modifier, and never on a key
 * that is held (one press, one record).
 */
export const RecordPagerControls = (props: { pager: RecordPager; keys?: boolean }) => {
  const t = usePagerMessages();
  let prev: HTMLElement | undefined;
  let next: HTMLElement | undefined;
  onMount(() => {
    // one pager of a head takes the keys; the line of a head that scrolled away carries a copy (`keys={false}`)
    if (props.keys === false) return;
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.repeat || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (ownsArrows(event.target) || overlayOpen()) return;
      const step = event.key === "ArrowLeft" ? (props.pager.prev ? prev : undefined) : props.pager.next ? next : undefined;
      if (!step) return;
      event.preventDefault();
      // the same link a press takes, so `onNavigate` and the browser's own way stay one path; where the head scrolled
      // away, the copy in its line is the one within reach
      const way = step.dataset.step;
      const copies = [
        ...(step.closest("[data-slot='head']") ?? step.parentElement!).querySelectorAll<HTMLElement>(`[data-step="${way}"] .k2-btn`),
      ];
      (copies.find((copy) => !copy.closest("[inert]") && copy.checkVisibility()) ?? copies[0])?.click();
    };
    document.addEventListener("keydown", keys);
    onCleanup(() => document.removeEventListener("keydown", keys));
  });
  const locale = useLocale();
  return (
    <nav class="k2-pager" data-k2-part="RecordHead.pager" aria-label={t().pager}>
      <span ref={(element) => (prev = element)} class="k2-pager-step" data-step="prev">
        <Button
          variant="ghost"
          icon="chevron-left"
          label={t().previous}
          href={props.pager.prev?.href}
          onNavigate={props.pager.prev?.onNavigate}
          disabled={!props.pager.prev}
        />
      </span>
      <Link
        class="k2-pager-at"
        href={props.pager.list.href}
        onNavigate={props.pager.list.onNavigate}
        aria-label={t().toList({ index: props.pager.index, total: props.pager.total })}
      >
        {/* the place of "3" as wide as the largest place, so "9 von 17" and "10 von 17" stand alike */}
        <span class="k2-pager-index" style={digitsRoom(props.pager.total.toLocaleString(locale()))}>
          {props.pager.index.toLocaleString(locale())}
        </span>
        {t().ofTotal({ total: props.pager.total })}
      </Link>
      <span ref={(element) => (next = element)} class="k2-pager-step" data-step="next">
        <Button
          variant="ghost"
          icon="chevron-right"
          label={t().next}
          href={props.pager.next?.href}
          onNavigate={props.pager.next?.onNavigate}
          disabled={!props.pager.next}
        />
      </span>
    </nav>
  );
};
