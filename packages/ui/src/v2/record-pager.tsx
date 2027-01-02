import { Link } from "@k2b/ssr/nav";
import { onCleanup, onMount, Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { Button } from "./button";
import { digitsRoom } from "./marks";
import { usePagerMessages } from "./pager-messages";
import type { OnNavigate } from "./types";

/** A place a pager leads to: an address, opened in place with `onNavigate` where the app does that. */
export type PagerTarget = { href: string; onNavigate?: OnNavigate };

/** Paging through the records of a list from one record's head (`RecordHead pager`), as Mail, Grids and Files do. */
export type RecordPager = CountedPager | BesidePager;

/** A record that stands without its list: its place in it, and the way back. */
type CountedPager = {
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

/** A record that stands beside its list, which shows the record's place itself. */
type BesidePager = {
  /** The `id` of the list's element. ↑ and ↓ page also with the focus in it, and its rows no longer walk with these keys. */
  beside: string;
  /** The record above this one; left out on the first record, where its button stays, disabled. */
  prev?: PagerTarget;
  /** The record below this one; left out on the last record, where its button stays, disabled. */
  next?: PagerTarget;
};

/**
 * The pager at the end of a record's head: "‹", "3 von 17" as a link to the list, "›". On the phone only the two
 * symbols stand. ← and → page as well, but not in a field, a dialog or a menu, not with a modifier, and never on a key
 * that is held (one press, one record). Beside its list it has no count, its symbols point up and down, and ↑ and ↓
 * page by the same rules.
 */
export const RecordPagerControls = (props: { pager: RecordPager; keys?: boolean }) => {
  const t = usePagerMessages();
  const counted = () => ("beside" in props.pager ? undefined : props.pager);
  let nav: HTMLElement | undefined;
  let prev: HTMLElement | undefined;
  let next: HTMLElement | undefined;
  onMount(() => {
    // one pager of a head takes the keys; the line of a head that scrolled away carries a copy (`keys={false}`). The
    // keys load on their own, so a head without a pager carries none of them.
    if (props.keys === false) return;
    let stop: (() => void) | undefined;
    let gone = false;
    onCleanup(() => {
      gone = true;
      stop?.();
    });
    void import("./record-pager-keys").then(({ pageWithKeys }) => {
      if (!gone && nav && prev && next) stop = pageWithKeys(nav, prev, next, () => props.pager);
    });
  });
  const locale = useLocale();
  return (
    <nav
      ref={(element) => (nav = element)}
      class="k2-pager"
      data-k2-part="RecordHead.pager"
      data-keys={props.keys === false ? undefined : counted() ? "" : "beside"}
      aria-label={t().pager}
    >
      <span ref={(element) => (prev = element)} class="k2-pager-step" data-step="prev">
        <Button
          variant="ghost"
          icon={counted() ? "chevron-left" : "chevron-up"}
          label={counted() ? t().previous : t().above}
          href={props.pager.prev?.href}
          onNavigate={props.pager.prev?.onNavigate}
          disabled={!props.pager.prev}
        />
      </span>
      <Show when={counted()}>
        {(pager) => (
          <Link
            class="k2-pager-at"
            href={pager().list.href}
            onNavigate={pager().list.onNavigate}
            aria-label={t().toList({ index: pager().index, total: pager().total })}
          >
            {/* the place of "3" as wide as the largest place, so "9 von 17" and "10 von 17" stand alike */}
            <span class="k2-pager-index" style={digitsRoom(pager().total.toLocaleString(locale()))}>
              {pager().index.toLocaleString(locale())}
            </span>
            {t().ofTotal({ total: pager().total })}
          </Link>
        )}
      </Show>
      <span ref={(element) => (next = element)} class="k2-pager-step" data-step="next">
        <Button
          variant="ghost"
          icon={counted() ? "chevron-right" : "chevron-down"}
          label={counted() ? t().next : t().below}
          href={props.pager.next?.href}
          onNavigate={props.pager.next?.onNavigate}
          disabled={!props.pager.next}
        />
      </span>
    </nav>
  );
};
