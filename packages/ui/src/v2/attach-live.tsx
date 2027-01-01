import { createEffect, createRenderEffect, createRoot, createSignal, on, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { watchShowing } from "../internal/watch-gone";
import { useUiMessages } from "../intl/messages";
import { useDialog, useDrawer } from "./behavior/overlays";
import { type GripOptions, useGrip } from "./behavior/resize";
import { custom, Icon } from "./marks";
import { ConfirmDialog, type ConfirmOptions, usePhone } from "./overlays";
import { resolveRailWords } from "./rail-messages";
import { boxesOf, columnBeside, columnsOf, keptAt, lineOf, moveTo, pairable, rowOf, seamPane, standing } from "./seam-pane";
import { attachedPair } from "./table-attach";
import { columnGrip } from "./table-columns";
import { tipText } from "./tips";
import { type ToastOptions, Toasts } from "./toast";
import { writeWidthCookie } from "./width-cookie";

// The parts of an attached Workspace that need @ui-sdk/core: the sidebar's drawer, the alert dialog of
// `Dialog.confirm` and the toaster. `attachWorkspace` loads this module on their first use, so a page whose person
// never opens the drawer, asks nothing and is told nothing loads none of it.

const confirmKey = Symbol.for("k2b.ui.v2.confirm");
const toasterKey = Symbol.for("k2b.ui.v2.toaster");
const focusable =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
// the way the sidebar's seam shuts and opens the sidebar (`attachWorkspace`)
const collapseKey = Symbol.for("k2b.ui.v2.collapseSidebar");

/** A grip the server rendered, alive: what a press or a key that came before it was do now, and its end. */
export type GripHandle = {
  press: (event: PointerEvent) => void;
  key: (event: KeyboardEvent) => void;
  /** A click that a line between two column heads hands on to the heading under it. */
  click?: (event: MouseEvent) => void;
  /** The column it moves and the two beside its line (`followLines`). */
  columns: readonly (HTMLElement | undefined)[];
  stop: () => void;
};

export type Live = {
  /** Brings a grip of the server's workspace alive; nothing when the page holds no column for it. */
  bindGrip: (grip: HTMLElement) => GripHandle | undefined;
  openDrawer: () => void;
  /**
   * Opens the context column of `split` as a drawer for its `Button opensSide` (`trigger`). `around`: the island around
   * the split, which may have drawn it anew since the press.
   */
  openSide: (split: Element, around: Element | null, trigger: HTMLElement) => void;
  ask: (options: ConfirmOptions) => Promise<boolean>;
  show: (message: string, options: ToastOptions | undefined, id: string) => void;
  dismiss: (id: string) => void;
  stop: () => void;
};

const shown = (element: Element | null | undefined) => element instanceof HTMLElement && element.getClientRects().length > 0;
/**
 * Where the focus goes when the context column `pane` closes: to the button that opens it, or, while the button's bar
 * keeps it in a "…" menu, to that "…" (the nearest one around the button, or the host's that stands for it). The bar may
 * have drawn the button anew meanwhile.
 */
const openerOf = (pane: HTMLElement, trigger: HTMLElement): HTMLElement | undefined => {
  const split = rowOf(pane);
  const button = trigger.isConnected ? trigger : split?.querySelector<HTMLElement>(".k2-btn[data-opens-side]");
  if (!button || shown(button)) return button ?? undefined;
  for (let around = button.parentElement; around && around !== split; around = around.parentElement) {
    const more = [...around.querySelectorAll<HTMLElement>("[data-k2-fold-host], .k2-bar-fold .k2-btn")].find(shown);
    if (more) return more;
  }
  return [...document.querySelectorAll<HTMLElement>("[data-k2-host-menu-button]")].find(shown);
};

/**
 * The island around `element` that has not drawn itself yet: what it holds is the server's. `@k2b/ssr` takes the
 * island's properties, a comment before its markup, out of it as it draws.
 */
const asleepAround = (element: Element) => {
  const around = element.closest("solid-island, solid-client");
  return around?.firstChild?.nodeValue?.startsWith("ssr-props:") ? around : null;
};
/**
 * The context column of a split (`Pane side`) as it stands now, also after an island drew it anew. When the island
 * `around` the whole split drew itself, its split with the same context column has taken the place of this one.
 */
const sideOf = (split: Element, around: Element | null): HTMLElement | undefined => {
  const side = boxesOf(split).find((box): box is HTMLElement => box instanceof HTMLElement && box.matches(".k2-pane[data-side]"));
  if (split.isConnected || !side || !around?.isConnected) return split.isConnected ? side : undefined;
  return [...around.querySelectorAll(".k2-split")]
    .map((each) => sideOf(each, null))
    .find((each) => each?.getAttribute("aria-label") === side.getAttribute("aria-label"));
};
const typedIn = 'textarea, input:is(:not([type]), [type="text"], [type="search"], [type="email"], [type="url"], [type="tel"])';
/**
 * How the person left what `column` holds, for the same column drawn anew: its scroll position, the focus, and, where the
 * server drew it (`sent`), the text typed into its fields. `@k2b/ssr` carries these over for what stands in an island
 * when it comes alive; the dialog holds the column meanwhile.
 */
const leftIn = (column: HTMLElement, sent: unknown): (() => void) => {
  const scroller = () => column.querySelector<HTMLElement>(":scope > .k2-scroll");
  const fields = () => [...column.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(typedIn)];
  const same = (field: HTMLElement) => [field.localName, field.getAttribute("name"), field.getAttribute("aria-label")].join();
  const top = scroller()?.scrollTop ?? 0;
  const before = fields();
  const typed = sent ? before.map((field) => (field.value === field.defaultValue ? undefined : field.value)) : [];
  const active =
    document.activeElement instanceof HTMLElement && column.contains(document.activeElement) ? document.activeElement : undefined;
  const at = active ? [...column.querySelectorAll("*")].indexOf(active) : -1;
  const field = before.find((each) => each === active);
  const [start, end] = [field?.selectionStart ?? null, field?.selectionEnd ?? null];
  return () => {
    const after = fields();
    if (after.length === before.length)
      typed.forEach((text, index) => {
        const next = after[index];
        const old = before[index];
        if (text === undefined || !next || !old || same(next) !== same(old) || next.disabled || next.readOnly) return;
        next.value = text;
        next.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
      });
    const scroll = scroller();
    if (scroll) scroll.scrollTop = top;
    if (!active) return;
    const next = [...column.querySelectorAll<HTMLElement>("*")][at];
    const target = next?.localName === active.localName ? next : [...column.querySelectorAll<HTMLElement>(focusable)].find(shown);
    target?.focus({ preventScroll: true });
    if (start !== null && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement))
      target.setSelectionRange(start, end);
  };
};

const Parts = (props: {
  element: HTMLElement;
  host: HTMLElement;
  toggle?: HTMLElement;
  aside?: HTMLElement;
  drawer: (set: (open: (was: boolean) => boolean) => void) => void;
  side: (open: Live["openSide"]) => void;
}) => {
  const t = useUiMessages();
  const element = props.element;
  const toggle = props.toggle;
  const aside = props.aside;
  const [open, setOpen] = createSignal(false);
  const phone = usePhone();
  const [sheet, setSheet] = createSignal(phone());
  props.drawer((next) => setOpen(next(open())));
  // A context column that gives way (`Button opensSide`): the button that opened it is bound to its drawer, so from then
  // on the drawer's own trigger answers it; another button binds the drawer anew.
  const [side, setSide] = createSignal<{ pane: HTMLElement; trigger: HTMLElement }>();
  const [sideOpen, setSideOpen] = createSignal(false);
  props.side((split, around, trigger) => {
    const now = side();
    // an island may have drawn the column anew while this file loaded
    const pane = sideOf(split, around);
    if (!pane) return;
    if (now?.trigger === trigger && now.pane === pane) return;
    setSide({ pane, trigger });
    setSideOpen(true);
  });
  let sideFocus: Element | null = null;
  // The column stays open until the person closes it. By itself it closes only when its split has room for it again:
  // the column then stands there, empty while the dialog holds its content. Where its button stands says nothing, as the
  // button's bar moves it into a "…" menu whenever it has no room (#7547). A column that its island draws anew takes the
  // place of the one before in the dialog; a split or a column that leaves the page takes the dialog with it.
  createEffect(() => {
    const current = side();
    const split = current && rowOf(current.pane);
    if (!split || !sideOpen()) return;
    const around = asleepAround(split);
    const look = () => {
      if (!sideOpen()) return;
      const pane = sideOf(split, around);
      if (pane && pane !== current.pane) {
        setSide({ pane, trigger: current.trigger });
        return;
      }
      if (shown(split) && pane && !shown(pane)) return;
      sideFocus = document.activeElement;
      setSideOpen(false);
    };
    onCleanup(watchShowing([split, current.pane], look));
  });
  // A sheet on the phone, a drawer elsewhere: as it opened, until it has closed, also when the phone is turned meanwhile.
  const [sideSheet, setSideSheet] = createSignal(phone());
  let sideHeld = false;
  const present = () => {
    if (!sideOpen() && !sideHeld) setSideSheet(phone());
  };
  // A hidden column has no scroll range, so keep its last visible position across moves, even when crossing from a sheet
  // to a drawer.
  createRenderEffect(() => {
    const current = side();
    if (!current) return;
    const { pane, trigger } = current;
    const scroll = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
    let top = 0;
    const remember = () => {
      // WebKit can already scroll the outgoing sheet when the split has gained room for the pane.
      if (scroll?.clientHeight && (!sideOpen() || !pane.clientHeight)) top = scroll.scrollTop;
    };
    const leave = (event: FocusEvent) => {
      if (!event.relatedTarget && !shown(pane)) openerOf(pane, trigger)?.focus({ preventScroll: true });
    };
    const sizes = new ResizeObserver(() => {
      if (top && scroll?.clientHeight && !scroll.scrollTop) scroll.scrollTop = top;
    });
    if (scroll) sizes.observe(scroll);
    scroll?.addEventListener("scroll", remember);
    pane.addEventListener("focusout", leave);
    onCleanup(() => {
      sizes.disconnect();
      scroll?.removeEventListener("scroll", remember);
      pane.removeEventListener("focusout", leave);
    });
  });

  // The drawer holds the sidebar's one stable box while it is open (the column is hidden then) and gives it back when it
  // closes: what Solid renders in it keeps rendering there, islands in it stay alive, and its scroll position and open
  // folds stay as they were. A sidebar that leaves the page while the drawer is open (its Workspace renders none) closes
  // the drawer and goes with it.
  const body = aside?.querySelector<HTMLElement>(":scope > .k2-ws-side-body") ?? undefined;
  let panel: HTMLElement | undefined;
  let refocus = false;
  createRenderEffect(
    on(
      phone,
      (next) => {
        // Capture focus before changing presentation: removing the old popup first loses its active element.
        if (open()) {
          refocus = (panel?.contains(document.activeElement) ?? false) || document.activeElement === toggle;
          setOpen(false);
        }
        setSheet(next);
        present();
      },
      { defer: true },
    ),
  );
  const fill = (popup: HTMLElement) => {
    panel = popup;
    if (!aside || !body) return;
    popup.append(body);
    const gone = new MutationObserver(() => {
      if (!aside.isConnected) setOpen(false);
    });
    gone.observe(element, { childList: true });
    onCleanup(() => {
      gone.disconnect();
      if (!aside.isConnected) return;
      aside.append(body);
      // the drawer closed because its button left: the focus it held goes to the column's current entry where the
      // window grew, or to the host's own button for the navigation where the host's bar took it (a hosted workspace
      // under 64rem, `data-k2-host-navigation-button`)
      if (!refocus) return;
      refocus = false;
      requestAnimationFrame(() => {
        [
          toggle,
          aside.querySelector<HTMLElement>('[aria-current="page"], a[href], button:not([disabled])'),
          ...document.querySelectorAll<HTMLElement>("[data-k2-host-navigation-button]"),
        ]
          .find(shown)
          ?.focus();
      });
    });
  };

  // When the window grows while the drawer is open, the sidebar is a column again and the drawer closes. Its button is
  // gone then, so a focus inside the drawer goes to the column's current entry once the entries are back there. Where a
  // host's bar takes the navigation instead (a hosted workspace under 64rem), it goes to the host's button for it.
  const sizes = new ResizeObserver(() => {
    if (!open() || !toggle || toggle.getClientRects().length > 0) return;
    refocus = (panel?.contains(document.activeElement) ?? false) || document.activeElement === toggle;
    setOpen(false);
  });
  sizes.observe(element);
  onCleanup(() => sizes.disconnect());

  // Picking an entry (a link, a button that opens no disclosure, menu or dialog) closes the drawer; the page it opens is
  // what matters.
  const pick = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest("a[href], button:not([aria-expanded]):not([aria-haspopup])"))
      setOpen(false);
  };

  // Both presentations use the same trigger, focus handling and stable sidebar body. A phone uses the dialog's
  // existing sheet driver (including swipe dismissal); a tablet keeps the drawer from the start edge.
  const Navigation = (props: { sheet?: boolean }) => {
    const overlay = props.sheet
      ? useDialog(() => ({ open: open(), onOpenChange: setOpen, presentation: "sheet" }))
      : useDrawer(() => ({ open: open(), onOpenChange: setOpen, side: "start" }));
    if (toggle) onCleanup(overlay.bindTrigger(toggle));
    return (
      <overlay.Popup
        ref={fill}
        class={props.sheet ? "k2-drawer k2-dialog" : "k2-drawer"}
        data-k2-part="Drawer"
        aria-label={t().sidebar}
        style={custom({ "--k2-drawer-w": element.style.getPropertyValue("--k2-ws-side") || undefined })}
        backdrop={{ class: "k2-backdrop" }}
        onClick={pick}
      >
        <Show when={props.sheet}>
          <div class="k2-dialog-grip" aria-hidden="true" />
        </Show>
      </overlay.Popup>
    );
  };

  // Move the whole content, including Solid's markers between the head, status and scroller. The split keeps its
  // pane and gets the live nodes back in their current order, including anything that changed while open.
  const Side = (props: { pane: HTMLElement; trigger: HTMLElement; sheet?: boolean }) => {
    const overlay = props.sheet
      ? useDialog(() => ({ open: sideOpen(), onOpenChange: setSideOpen, presentation: "sheet" }))
      : useDrawer(() => ({ open: sideOpen(), onOpenChange: setSideOpen, side: "end" }));
    onCleanup(overlay.bindTrigger(props.trigger));
    const hold = (column: HTMLElement) => {
      let pane = props.pane;
      let waiting = asleepAround(pane);
      column.append(...pane.childNodes);
      sideHeld = true;
      // its island drew the column anew: the dialog holds the new one, as the person left the one before
      createRenderEffect(() => {
        const next = props.pane;
        if (next === pane) return;
        const keep = leftIn(column, waiting);
        if (pane.isConnected) pane.append(...column.childNodes);
        pane = next;
        waiting = asleepAround(pane);
        column.replaceChildren(...pane.childNodes);
        keep();
      });
      onCleanup(() => {
        const held = sideFocus;
        sideFocus = null;
        sideHeld = false;
        queueMicrotask(present);
        if (!pane.isConnected) return;
        pane.append(...column.childNodes);
        if (!held) return;
        // the focus stays where it was in the column; one on the dialog's own × goes to the column's first control
        const next = pane.contains(held) ? held : [...pane.querySelectorAll(focusable)].find(shown);
        if (next instanceof HTMLElement) requestAnimationFrame(() => next.focus({ preventScroll: true }));
      });
    };
    return (
      <overlay.Popup
        class={props.sheet ? "k2-drawer k2-dialog" : "k2-drawer"}
        data-k2-part="Drawer"
        data-k2-side=""
        aria-label={props.pane.getAttribute("aria-label") ?? undefined}
        style={custom({ "--k2-drawer-w": props.pane.style.getPropertyValue("--k2-pane-w") || undefined })}
        finalFocus={() => openerOf(props.pane, props.trigger)}
        backdrop={{ class: "k2-backdrop" }}
      >
        <Show when={props.sheet}>
          <div class="k2-dialog-grip" aria-hidden="true" />
        </Show>
        <overlay.Close
          class="k2-btn"
          data-variant="ghost"
          data-icon-only=""
          data-k2-side-close=""
          aria-label={t().close}
          data-k2-tip={tipText()}
        >
          <Icon name="x" />
        </overlay.Close>
        <section ref={hold} class="k2-pane" data-side="" />
      </overlay.Popup>
    );
  };

  return (
    <>
      <Show when={aside}>
        <Show when={sheet()} fallback={<Navigation />}>
          <Navigation sheet />
        </Show>
      </Show>
      <Show when={side()}>
        {(column) => (
          <Show when={column().trigger} keyed>
            {(trigger) => (
              <Show when={sideSheet()} fallback={<Side pane={column().pane} trigger={trigger} />}>
                <Side pane={column().pane} trigger={trigger} sheet />
              </Show>
            )}
          </Show>
        )}
      </Show>
      {/* it answers on the live host; the workspace keeps the asking function the page finds (`attachWorkspace`) */}
      <ConfirmDialog host={() => props.host} />
      <Toasts />
    </>
  );
};

// ── Grips ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where a grip the server rendered moves its column: the width it reads and writes in the page, and how the column
 * measures beside the others. The same as the grips of an island (`Seam` in layout.tsx, the column grip in
 * content.tsx), read from the page instead of from props.
 */
type GripPlace = Pick<GripOptions, "measure" | "observe" | "rest"> & {
  value: () => number;
  /** Gives the column `px`; returns the width it got where a neighbour's limits gave it less. */
  write: (px: number) => number | undefined;
  /** Puts the column back to its default. */
  back?: () => void;
  /** Puts both columns of a grip between two widths back to their defaults; returns the first one's. */
  reset?: () => number;
  /** The least the column can take where a neighbour's limits ask more than its own minimum. */
  min?: () => number;
  direction: 1 | -1;
  retained?: HTMLElement;
  /** The workspace whose sidebar this grip shuts and opens (`Workspace collapsible`). */
  collapses?: HTMLElement;
};

const pixels = (value: string | null | undefined) => Number.parseFloat(value ?? "") || 0;
/** How much `element` can give: its rendered width above its own minimum. */
const slackOf = (element: Element) => Math.max(0, element.getBoundingClientRect().width - leastOf(element));
/** The least width of a column, which the stylesheet holds it at. */
const leastOf = (element: Element) => pixels(getComputedStyle(element).minWidth);
/**
 * What the columns of client components need beside each other, with their lines: the server did not draw them, so the
 * room it names for its columns (`data-k2-room`) is without them.
 */
const unsent = (workspace: HTMLElement) => {
  const split = [...workspace.querySelectorAll<HTMLElement>(":scope > .k2-ws-main .k2-split")].find((each) => !each.closest(".k2-pane"));
  const columns = split ? columnsOf(split) : [];
  const late = columns.filter((column) => column.parentElement?.matches("solid-client"));
  // one line less than columns, as many as the server counted for those it drew
  const lines = late.length - (late.length === columns.length ? 1 : 0);
  return late.length === 0 ? 0 : late.reduce((sum, column) => sum + leastOf(column), lines);
};
/** A width the page keeps in a custom property of `element`. */
const property = (element: HTMLElement, name: string) => ({
  value: () => pixels(element.style.getPropertyValue(name)),
  write: (px: number) => {
    element.style.setProperty(name, `${px}px`);
    return undefined;
  },
});
/** Where the page keeps a pane's width, if it does: the kept width follows, or is forgotten (`null`). */
const keep = (pane: HTMLElement | undefined, px: number | null) => {
  const kept = pane && keptAt(pane);
  if (kept) writeWidthCookie(kept.key, kept.index, px);
};
/** The most a pane may take where the page keeps its width. */
const most = (pane: HTMLElement | undefined) => (pane && keptAt(pane)?.max) || Number.POSITIVE_INFINITY;
/**
 * The grip between two panes with widths moves the line between them: one grows as the other gives way, each within
 * its limits, on whole pixels, and no other column changes (#5387). The grip says the first pane's width.
 */
const pairPlace = (left: HTMLElement, right: HTMLElement, observe: () => Element[]): GripPlace => {
  // its minimum as the grip counts it: a pane after a line stands at its minimum without the line (v2.css)
  const least = (pane: HTMLElement) => pixels(pane.style.getPropertyValue("--k2-pane-min")) + lineOf(pane);
  const both = () => Math.round(standing(left) + standing(right));
  // the first pane goes down to its minimum, or as far as the second can grow
  const min = () => Math.max(least(left), both() - most(right));
  return {
    value: property(left, "--k2-pane-w").value,
    min,
    write: (px) => {
      const next = Math.round(Math.min(Math.max(px, min()), most(left), both() - least(right)));
      const rest = both() - next;
      moveTo(left, next);
      moveTo(right, rest);
      keep(right, rest);
      return next;
    },
    reset: () => {
      moveTo(left, undefined);
      moveTo(right, undefined);
      keep(right, null);
      return pixels(left.dataset.k2WidthDefault);
    },
    retained: left,
    direction: 1,
    measure: () => {
      const now = standing(left);
      if (!now) return undefined;
      return { now, max: Math.min(now + standing(right) - least(right), most(left)) };
    },
    observe,
  };
};

const placeOf = (grip: HTMLElement): GripPlace | undefined => {
  const seam = grip.parentElement;
  const row = seam?.parentElement;
  if (!seam || !row) return undefined;
  const observe = () => [row, ...boxesOf(row)];
  const before = columnBeside(seam, "before");
  const after = columnBeside(seam, "after");
  // the sidebar's grip: it leaves every column its minimum (the room the workspace names)
  if (before?.classList.contains("k2-ws-side"))
    return {
      ...property(row, "--k2-ws-side"),
      direction: 1,
      measure: () => {
        const max = row.clientWidth - pixels(row.dataset.k2Room) - unsent(row) + pixels(grip.dataset.reset);
        const now = before.getBoundingClientRect().width;
        return now ? { now, max } : undefined;
      },
      observe,
      collapses: row.hasAttribute("data-collapsible") ? row : undefined,
    };
  if (pairable(before) && pairable(after)) return pairPlace(before, after, observe);
  // a seam of a split: the pane on its right moves it if it has a width, else the pane on its left
  const moving = seamPane(seam);
  if (!moving) return undefined;
  const narrow = moving.style.getPropertyValue("--k2-pane-narrow") !== "";
  return {
    value: property(moving, "--k2-pane-w").value,
    write: (px) => {
      moving.removeAttribute("data-narrow");
      moveTo(moving, px);
      return undefined;
    },
    back: () => moveTo(moving, undefined),
    rest: narrow
      ? {
          on: () => moving.hasAttribute("data-narrow"),
          back: () => {
            moveTo(moving, undefined);
            moving.setAttribute("data-narrow", "");
          },
        }
      : undefined,
    retained: moving,
    direction: moving === after ? -1 : 1,
    measure: () => {
      const now = standing(moving);
      if (!now) return undefined;
      // the flexible panes beside it give way down to their minimum (a pane with a width keeps it)
      let slack = 0;
      for (const other of columnsOf(row)) if (other.matches(".k2-pane:not([data-width])")) slack += slackOf(other);
      return { now, max: now + slack };
    },
    observe,
  };
};

/** A grip of the server's markup with the behaviour of an island's (`useGrip`): its values follow on the element. */
const bindGrip = (grip: HTMLElement): GripHandle | undefined => {
  const line = grip.classList.contains("k2-cgrip");
  const pair = line ? attachedPair(grip) : undefined;
  const place = line ? undefined : placeOf(grip);
  if (!pair && !place) return undefined;
  return createRoot((dispose) => {
    const column = pair && columnGrip(() => pair);
    const handle = column ?? (place && useGrip(placeOptions(grip, place)));
    if (!handle) return undefined;
    const click = column?.onClick;
    handle.ref(grip);
    const attribute = (name: string, read: () => string | number | undefined) =>
      createRenderEffect(() => {
        const next = read();
        if (next === undefined) grip.removeAttribute(name);
        else grip.setAttribute(name, String(next));
      });
    attribute("aria-label", () => handle["aria-label"]);
    attribute("title", () => handle.title);
    attribute("aria-valuenow", () => handle["aria-valuenow"]);
    attribute("aria-valuemax", () => handle["aria-valuemax"]);
    attribute("aria-valuetext", () => handle["aria-valuetext"]);
    attribute("data-dragging", () => handle["data-dragging"]);
    grip.addEventListener("pointerdown", handle.onPointerDown);
    grip.addEventListener("keydown", handle.onKeyDown);
    grip.addEventListener("dblclick", handle.onDblClick);
    if (click) grip.addEventListener("click", click);
    onCleanup(() => {
      if (click) grip.removeEventListener("click", click);
      grip.removeEventListener("pointerdown", handle.onPointerDown);
      grip.removeEventListener("keydown", handle.onKeyDown);
      grip.removeEventListener("dblclick", handle.onDblClick);
      // a drag that ends because its column left: the grip stays and stands for the next one
      grip.removeAttribute("data-dragging");
    });
    const line = grip.parentElement;
    const columns = line ? [seamPane(line), columnBeside(line, "before"), columnBeside(line, "after")] : [];
    return { press: handle.onPointerDown, key: handle.onKeyDown, click, columns, stop: dispose };
  });
};

const placeOptions = (grip: HTMLElement, place: GripPlace): GripOptions => {
  const [value, setValue] = createSignal(place.value());
  const workspace = place.collapses;
  const words = resolveRailWords();
  // whether the sidebar is shut now, following every change (the seam, Mod+Alt+S)
  const [shut, setShut] = createSignal(workspace?.hasAttribute("data-collapsed") ?? false);
  if (workspace) {
    const follow = new MutationObserver(() => setShut(workspace.hasAttribute("data-collapsed")));
    follow.observe(workspace, { attributes: true, attributeFilter: ["data-collapsed"] });
    onCleanup(() => follow.disconnect());
  }
  const named = grip.getAttribute("aria-label") ?? "";
  return {
    label: () => (workspace ? (shut() ? words.sidebarSeamCollapsed : words.sidebarSeam) : named),
    // the width as it stands at each use: the grip beside it may have moved the same pane (a pair, #5387)
    value: () => {
      value();
      return place.value();
    },
    onChange: (px) => {
      const next = Math.min(px, Math.max(pixels(grip.getAttribute("aria-valuemin")), most(place.retained)));
      const got = place.write(next) ?? next;
      setValue(got);
      keep(place.retained, got);
    },
    // where the width is kept: back to the default, and the kept width is forgotten; elsewhere Enter puts the default
    // back within the room there is
    onReset: place.reset
      ? () => {
          const px = place.reset?.() ?? 0;
          setValue(px);
          keep(place.retained, null);
        }
      : place.retained && keptAt(place.retained)
        ? () => {
            const px = pixels(grip.dataset.reset);
            setValue(px);
            place.back?.();
            keep(place.retained, null);
          }
        : undefined,
    // a seam that narrows its column to a rail says the rail as its minimum and keeps the column's own in data-min
    min: place.min ?? (() => pixels(grip.dataset.min ?? grip.getAttribute("aria-valuemin"))),
    reset: () => pixels(grip.dataset.reset),
    rest: place.rest && {
      on: place.rest.on,
      back: () => {
        place.rest?.back();
        setValue(place.value());
        keep(place.retained, null);
      },
    },
    direction: () => place.direction,
    measure: (element) => {
      const measured = place.measure(element);
      return measured && { ...measured, max: Math.min(measured.max, most(place.retained)) };
    },
    observe: place.observe,
    collapse: workspace
      ? {
          collapsed: shut,
          onCollapse: (next) => {
            // `attachWorkspace` shuts and opens it, keeps the focus and tells the page
            const set: unknown = Reflect.get(workspace, collapseKey);
            if (typeof set === "function") set(next);
          },
          text: () => words.sidebarCollapsed,
        }
      : undefined,
  };
};

/** Renders the live parts of one workspace into `host`, at the workspace's end (internal; see `attachWorkspace`). */
export const mountLive = (element: HTMLElement, host: HTMLElement): Live => {
  const toggle = element.querySelector<HTMLElement>(':scope > .k2-ws-main > [data-slot="head"] > .k2-ws-toggle') ?? undefined;
  const aside = element.querySelector<HTMLElement>(":scope > .k2-ws-side") ?? undefined;
  let setDrawer: (next: (was: boolean) => boolean) => void = () => {};
  let openSide: Live["openSide"] = () => {};
  const stop = render(
    () => (
      <Parts
        element={element}
        host={host}
        toggle={toggle}
        aside={aside}
        drawer={(set) => (setDrawer = set)}
        side={(open) => (openSide = open)}
      />
    ),
    host,
  );
  const region = host.querySelector("[data-k2-toaster]");
  return {
    bindGrip,
    openDrawer: () => setDrawer(() => true),
    openSide: (split, around, trigger) => openSide(split, around, trigger),
    // a question or a toast after `stop` finds no dialog or toaster: it is not asked (false) and not shown
    ask: (options) => {
      const ask: unknown = Reflect.get(host, confirmKey);
      return typeof ask === "function" ? Promise.resolve(Reflect.apply(ask, undefined, [options])).then(Boolean) : Promise.resolve(false);
    },
    show: (message, options, id) => {
      const show: unknown = region ? Reflect.get(region, toasterKey) : undefined;
      if (typeof show === "function") Reflect.apply(show, undefined, [message, options, id]);
    },
    dismiss: (id) => {
      const show: unknown = region ? Reflect.get(region, toasterKey) : undefined;
      const dismiss: unknown = typeof show === "function" ? Reflect.get(show, "dismiss") : undefined;
      if (typeof dismiss === "function") Reflect.apply(dismiss, undefined, [id]);
    },
    stop,
  };
};
