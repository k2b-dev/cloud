import { resizeKey } from "../internal/resize-key";
import { keyboardPlatform } from "../intl/shortcut";
import type { GripHandle, Live } from "./attach-live";
import type { ConfirmOptions } from "./overlays";
import type { RailParts } from "./rail-base";
import { keepSidebar } from "./rail-keep";
import { boxesOf, seamPane, standing } from "./seam-pane";
import type { ToastOptions } from "./toast";
import { resolveWorkspaceMessages } from "./workspace-messages";

// A `Workspace` renders on the server as plain markup: the frame, its columns, heads and bars need no script. What
// needs the browser comes from `attachWorkspace`: the drawer of the sidebar, the collapse of the sidebar, the alert
// dialog of `Dialog.confirm`, the toaster of `useToast`, the grips (in the middle of their lines, and moving their
// columns by pointer and keys) and the folds of the `Nav`. A Workspace inside an island attaches itself when it mounts; `attachWorkspaces` attaches every other one.

export type AttachOptions = {
  /**
   * The person collapsed or expanded the sidebar (its seam or Mod+Alt+S): keep it, such as in a cookie, so the next
   * page renders it the same way from the server (`Workspace` `sidebarCollapsed`).
   */
  onSidebarCollapsedChange?: (collapsed: boolean) => void;
};

const attached = Symbol.for("k2b.ui.v2.workspace.attached");
// the keys under which the page finds its asking and toasting functions (`Dialog.confirm`, `useToast`)
const confirmKey = Symbol.for("k2b.ui.v2.confirm");
const sidebarKey = Symbol.for("k2b.ui.v2.toggleSidebar");
// the way the sidebar's seam shuts and opens the sidebar (also in layout.tsx)
const collapseKey = Symbol.for("k2b.ui.v2.collapseSidebar");
// the options of the page's frame entry (`attachWorkspaces`), which a Workspace that attaches itself (an island) uses too
const pageKey = Symbol.for("k2b.ui.v2.pageOptions");
// … or, before the page's frame entry is there, the last change of a sidebar it has not heard of
const pageOptions = (): AttachOptions | boolean | undefined => Reflect.get(document, pageKey);
const toasterKey = Symbol.for("k2b.ui.v2.toaster");
const island = "solid-island, solid-client";

// ── Grips ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Keeps every grip in the vertical middle of the part of its line that is in sight (mockup resize.js): a line taller
 * than its scroller, such as the one beside a record's info column, would otherwise hold its grip below the window.
 * Until the page is live the grip stands in the middle of the line, at most half a window down (CSS). One frame
 * measures every grip first and then moves them, so several grips cost one layout.
 */
const grips = new Map<HTMLElement, { clips: HTMLElement[]; width?: () => number | undefined }>();
let frame = 0;
let sizes: ResizeObserver | undefined;

/** The middle of the part of the grip's line in sight, from the line's top; nothing when the line is out of sight. */
const middleOf = (grip: HTMLElement, clips: readonly HTMLElement[]) => {
  const seam = grip.parentElement;
  if (!seam) return undefined;
  const line = seam.getBoundingClientRect();
  let top = Math.max(line.top, 0);
  let bottom = Math.min(line.bottom, window.innerHeight);
  for (const clip of clips) {
    const box = clip.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  const half = grip.offsetHeight / 2;
  // a line out of sight keeps its grip where it was
  return bottom - top < grip.offsetHeight ? undefined : Math.round((top + bottom) / 2 - line.top - half);
};
const placeAll = () => {
  frame = 0;
  const places = [...grips].map(([grip, { clips, width }]) => [grip, middleOf(grip, clips), width?.()] as const);
  for (const [grip, top, width] of places) {
    if (top !== undefined) grip.style.setProperty("--k2-grip-top", `${top}px`);
    if (width !== undefined) {
      const px = Math.round(width);
      grip.setAttribute("aria-valuenow", String(px));
      grip.setAttribute("aria-valuetext", resolveWorkspaceMessages().width({ px }));
    }
  }
};
const schedule = () => {
  frame ||= requestAnimationFrame(placeAll);
};
/** Only what stands above a line moves it. A list or a calendar beside it scrolls in every frame, and measuring lays out the page. */
const scrolled = ({ target }: Event) => {
  if (target instanceof Node && [...grips.keys()].some((grip) => target.contains(grip))) schedule();
};

/** Keeps one grip in the middle of its line in sight until the returned function stops it (internal). */
export const trackGrip = (grip: HTMLElement, width?: () => number | undefined): (() => void) => {
  const seam = grip.parentElement;
  // the boxes that clip the line: every scroller above it (they stay while the grip lives)
  const clips: HTMLElement[] = [];
  for (let up = seam?.parentElement; up; up = up.parentElement)
    if (/^(auto|scroll|hidden|clip)$/.test(getComputedStyle(up).overflowY)) clips.push(up);
  if (!grips.size) {
    sizes = new ResizeObserver(schedule);
    // a scroll anywhere above moves the part in sight; capture hears the scrollers, which do not bubble it
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    window.addEventListener("resize", schedule, { passive: true });
  }
  grips.set(grip, { clips, width });
  if (seam) sizes?.observe(seam);
  schedule();
  return () => {
    if (!grips.delete(grip)) return;
    if (seam) sizes?.unobserve(seam);
    if (grips.size) return;
    cancelAnimationFrame(frame);
    frame = 0;
    sizes?.disconnect();
    sizes = undefined;
    document.removeEventListener("scroll", scrolled, { capture: true });
    window.removeEventListener("resize", schedule);
  };
};

// ── Folds of the Nav ─────────────────────────────────────────────────────────────────────────────────────────────

/** A folding entry of a server's `Nav`: its button shows or hides the entries it controls. */
const bindFold = (button: HTMLElement): (() => void) => {
  const toggle = () => {
    const target = document.getElementById(button.getAttribute("aria-controls") ?? "");
    if (!target) return;
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(open));
    target.hidden = !open;
    // its chevron, as `Icon` names it
    const icon = button.querySelector(":scope > .k2-icon");
    icon?.classList.replace(open ? "ti-chevron-right" : "ti-chevron-down", open ? "ti-chevron-down" : "ti-chevron-right");
    icon?.setAttribute("data-name", open ? "chevron-down" : "chevron-right");
  };
  button.addEventListener("click", toggle);
  return () => button.removeEventListener("click", toggle);
};

// ── The workspace ────────────────────────────────────────────────────────────────────────────────────────────────

/** What belongs to this workspace itself: not to an island in it, nor to a workspace inside it. */
const own = <E extends Element>(element: HTMLElement, selector: string): E[] =>
  [...element.querySelectorAll<E>(selector)].filter((found) => found.closest(`${island}, [data-k2-workspace]`) === element);

let toastCount = 0;

// The uses waiting for live parts that did not load, of every workspace of the page, and the one notice that says so. "Retry" loads once and runs
// them all; when that fails as well (the page is likely from an older release), the notice offers to reload the page
// and can be closed, which answers every waiting question "no". The notice stands in the top layer of the page, so it
// is above an open dialog, and a lasting layer of @ui-sdk/core's (its layer registry), so a press on it reaches it.
type Waiting = { owner: HTMLElement; run: () => void; drop: () => void };
const pending = new Set<Waiting>();
let notice: HTMLElement | undefined;
let releaseLayer: (() => void) | undefined;
let retried = false;
const button = (text: string, press: () => void) => {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "k2-btn";
  element.dataset.variant = "text";
  const label = element.appendChild(document.createElement("span"));
  label.className = "k2-btn-label";
  label.textContent = text;
  element.addEventListener("click", press);
  return element;
};
const closeNotice = () => {
  releaseLayer?.();
  releaseLayer = undefined;
  notice?.remove();
  notice = undefined;
};
const showNotice = () => {
  if (notice?.dataset.retried === String(retried)) return;
  closeNotice();
  const words = resolveWorkspaceMessages();
  // the v2 scope of the workspace, beside the page's other content
  const scope = document.createElement("div");
  scope.className = "k2-ui";
  scope.dataset.k2WsFailed = "";
  scope.dataset.retried = String(retried);
  scope.style.display = "contents";
  const region = scope.appendChild(document.createElement("section"));
  region.className = "k2-ui k2-toasts";
  region.dataset.theme = "light";
  region.dataset.k2Part = "Toast";
  region.setAttribute("role", "alert");
  region.popover = "manual";
  const item = region.appendChild(document.createElement("ol")).appendChild(document.createElement("li"));
  item.className = "k2-toast";
  item.dataset.type = "error";
  const text = item.appendChild(document.createElement("span"));
  text.className = "k2-toast-text";
  text.textContent = words.controlsFailed;
  if (!retried)
    item.append(
      button(words.retry, () => {
        retried = true;
        closeNotice();
        const waiting = [...pending];
        pending.clear();
        for (const use of waiting) use.run();
      }),
    );
  else
    item.append(
      button(words.reloadPage, () => window.location.reload()),
      button(words.close, () => {
        closeNotice();
        const waiting = [...pending];
        pending.clear();
        for (const use of waiting) use.drop();
      }),
    );
  document.body.append(scope);
  region.showPopover?.();
  // A layer that stays, as the toaster is: a press on it neither closes an open dialog nor is taken by it. The registry
  // loads with the notice; should it not load either, the notice still shows and is pressed, and a first press on it
  // closes a dialog that closes on a press outside.
  void import("./behavior/layer").then(
    ({ bindPersistentLayer }) => {
      if (notice !== scope) return;
      releaseLayer = bindPersistentLayer(region);
      region.dataset.lasting = "";
    },
    () => {},
  );
  notice = scope;
};
/** Drops the waiting uses of a workspace that goes; the notice goes with the last one. */
const dropWaiting = (owner: HTMLElement) => {
  for (const use of [...pending])
    if (use.owner === owner) {
      pending.delete(use);
      use.drop();
    }
  if (pending.size === 0) closeNotice();
};

/** Where a person types: a shortcut there would take a letter from the text. */
const editable = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]') !== null;

/**
 * Brings one Workspace the server rendered alive (see the top of this module); returns the function that stops it.
 * Attaching it again does nothing. A Workspace inside an island calls it itself when it mounts.
 *
 * What it does at once needs no library: the grips' places, the folds of the `Nav`, the collapse of the sidebar and its
 * keys. The drawer, `Dialog.confirm`, `useToast` and moving a grip need @ui-sdk/core, which loads on their first use
 * (a press on the drawer's button, a question, a toast, a grip's press or key) and is fetched ahead when the pointer or
 * the focus reaches the button or a grip.
 */
export const attachWorkspace = (element: HTMLElement, options: AttachOptions = {}): (() => void) =>
  attach(element, options, element.closest(island) !== null);

/**
 * Attaches a Workspace that Solid renders in the browser, in an island or in a page that renders itself (internal: the
 * Workspace calls it when it mounts). It keeps its grips and the folds of its `Nav` itself.
 */
export const attachRenderedWorkspace = (element: HTMLElement): (() => void) => attach(element, {}, true);

/** `rendered`: Solid renders the workspace's grips and folds, which then need nothing from here. */
const attach = (element: HTMLElement, options: AttachOptions, rendered: boolean): (() => void) => {
  if (Reflect.get(element, attached)) return () => {};
  Reflect.set(element, attached, true);
  const stops: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, run: (event: Event) => void) => {
    target.addEventListener(type, run);
    stops.push(() => target.removeEventListener(type, run));
  };

  // The live parts stand at the end of the workspace, in an element without a box of its own. It is the page's
  // toaster from the start: `useToast` finds it and shows its first toast once the toaster has loaded.
  const host = document.createElement("div");
  host.dataset.k2WsLive = "";
  host.dataset.k2Toaster = "";
  host.style.display = "contents";
  element.append(host);
  const head = element.querySelector<HTMLElement>(':scope > .k2-ws-main > [data-slot="head"]');
  const toggle = head?.querySelector<HTMLElement>(":scope > .k2-ws-toggle");
  const aside = element.querySelector<HTMLElement>(":scope > .k2-ws-side");

  // The live parts load once; a load that fails is tried again by the next use, and a use that was waiting for it
  // says so at the bottom of the page with "Retry", which runs it again. Nothing waits in silence.
  let live: Promise<Live> | undefined;
  let stopped = false;
  const load = () => {
    live ??= import("./attach-live").then(
      ({ mountLive }) => {
        if (stopped) throw new Error("detached");
        const parts = mountLive(element, host);
        // from here on the drawer's own trigger answers the button
        toggle?.removeEventListener("click", first);
        stops.push(parts.stop);
        return parts;
      },
      (error: unknown) => {
        live = undefined;
        throw error;
      },
    );
    return live;
  };
  // Questions still waiting when the workspace goes (a navigation during the load) are answered "no".
  const waiting = new Set<(answer: boolean) => void>();
  /** Runs `use` with the live parts, once they are there; until the workspace goes, a failed load offers a retry. */
  const withLive = <T,>(use: (parts: Live) => T | Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const entry: Waiting = {
        owner: element,
        run: () => {
          if (stopped) return reject(new Error("detached"));
          load().then(
            (parts) => resolve(use(parts)),
            () => {
              if (stopped) return reject(new Error("detached"));
              pending.add(entry);
              showNotice();
            },
          );
        },
        drop: () => reject(new Error("closed")),
      };
      entry.run();
    });

  // a press before the drawer has loaded opens it once it is there
  const first = () => void withLive((parts) => parts.openDrawer()).catch(() => {});
  const show = (message: string, toastOptions?: ToastOptions) => {
    const id = `k2-toast-${Date.now().toString(36)}-${++toastCount}`;
    void withLive((parts) => parts.show(message, toastOptions, id)).catch(() => {});
    return id;
  };
  Reflect.set(
    host,
    toasterKey,
    Object.assign(show, {
      // Uses the same load and retry queue as show: even before loading, show then dismiss keep their order.
      dismiss: (id: string) => void withLive((parts) => parts.dismiss(id)).catch(() => {}),
    }),
  );
  // `Dialog.confirm` asks the first workspace of the page that answers
  Reflect.set(
    element,
    confirmKey,
    (question: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        waiting.add(resolve);
        withLive((parts) => parts.ask(question))
          .then(resolve, () => resolve(false))
          .finally(() => waiting.delete(resolve));
      }),
  );

  if (toggle) {
    toggle.addEventListener("click", first);
    stops.push(() => toggle.removeEventListener("click", first));
    const prefetch = () => void load().catch(() => {});
    listen(toggle, "pointerenter", prefetch);
    listen(toggle, "focus", prefetch);
  }

  // A `Button opensSide` opens the context column of its split as a drawer while the split stacks it (the button shows
  // only then). One listener for every such button, also one an island renders later; once the drawer is bound to a
  // button, its own trigger answers it.
  listen(element, "click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>(".k2-btn[data-opens-side]") : null;
    const split = button?.closest(".k2-split");
    const pane =
      split && boxesOf(split).find((box): box is HTMLElement => box instanceof HTMLElement && box.matches(".k2-pane[data-side]"));
    if (button && pane) void withLive((parts) => parts.openSide(pane, button)).catch(() => {});
  });

  // The sidebar that narrows to a rail of symbols: its seam (`useGrip` `collapse`), Mod+Alt+S, and the state kept by the
  // caller. The rail stays, so the sidebar never leaves the page.
  const seam = element.querySelector<HTMLElement>(":scope > .k2-ws-side + .k2-seam > .k2-grip");
  // a seam of the server's markup comes alive with its first use; shut or opened by Mod+Alt+S or a command before that,
  // it comes alive then, so its name and values follow the sidebar
  let wakeSeam: (() => void) | undefined;
  if (element.hasAttribute("data-collapsible") && aside && seam) {
    // the last focus in the sidebar or on its seam: the module hands it on, also one the phone took while it loaded
    let focus = document.activeElement;
    let gone = false;
    // Without its module the rail hands no focus on and closes no menu. A load that fails is tried again by the next use;
    // a deed that needed it says so with the notice's "Retry", which hands the focus on once it is there.
    let rail: Promise<RailParts | undefined> | undefined;
    const loadRail = () =>
      (rail ??= import("./rail-base").then(
        (base) => (gone ? undefined : base.mountRail(aside, seam, host, focus)),
        () => (rail = undefined),
      ));
    void loadRail();
    for (const part of [aside, seam]) {
      listen(part, "focusin", (event) => {
        if (event.target instanceof Element) focus = event.target;
        void loadRail();
      });
      // a focus the person moved away is not to be handed on; only one that hiding the sidebar took away is
      listen(part, "focusout", (event) => {
        if (event.target instanceof Element && event.target.getClientRects().length) focus = null;
      });
    }
    const settle = (held: Element | null) => {
      const entry: Waiting = {
        owner: element,
        run: () =>
          void loadRail().then((parts) => {
            if (parts) parts.settle(held);
            else if (!gone) {
              pending.add(entry);
              showNotice();
            }
          }),
        drop: () => {},
      };
      entry.run();
    };
    stops.push(() => {
      gone = true;
      void rail?.then((parts) => parts?.stop());
    });
    const tell = (collapsed: boolean) => {
      const now = pageOptions();
      const entry = typeof now === "object" ? now : undefined;
      const told = options.onSidebarCollapsedChange ?? entry?.onSidebarCollapsedChange;
      told?.(collapsed);
      // the mark's cookie keeps it; else the page's frame entry, once it comes, hears it
      if (!keepSidebar(collapsed) && !told && !entry) Reflect.set(document, pageKey, collapsed);
    };
    const set = (collapsed: boolean) => {
      if (element.hasAttribute("data-collapsed") === collapsed) return;
      const held = document.activeElement;
      element.toggleAttribute("data-collapsed", collapsed);
      settle(held);
      wakeSeam?.();
      tell(collapsed);
    };
    // what the seam did before the frame was there: the frame does it again, so the page hears it
    const early: unknown = Reflect.get(element, collapseKey);
    Reflect.set(element, collapseKey, set);
    if (typeof early === "boolean") tell(early);
    stops.push(() => Reflect.deleteProperty(element, collapseKey));
    // Mod+Alt+S and `toggleWorkspaceSidebar`; where the columns leave it no more room than its rail, nothing to toggle
    const toggleSidebar = (): boolean => {
      if (!seam.getClientRects().length) return false;
      set(!element.hasAttribute("data-collapsed"));
      return true;
    };
    Reflect.set(element, sidebarKey, toggleSidebar);
    stops.push(() => Reflect.deleteProperty(element, sidebarKey));
    listen(document, "keydown", (event) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (event.defaultPrevented || !event.altKey || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.code !== "KeyS") return;
      // AltGr (Ctrl+Alt on Windows) writes letters such as "ś"; typing and composing text is never a shortcut
      // (macOS has no AltGr, and Gecko reports its Option as AltGraph); with Command a field types nothing
      if (
        (keyboardPlatform() !== "apple" && event.getModifierState("AltGraph")) ||
        event.isComposing ||
        (editable(event.target) && !event.metaKey)
      )
        return;
      if (toggleSidebar()) event.preventDefault();
    });
  }

  // A grip of the server's markup moves its column as an island's does (`useGrip`), which needs @ui-sdk/core: it comes
  // alive when the pointer or the focus reaches it. A press or a key before that runs once it is there, if the press
  // still holds or the grip still has the focus; a load that fails on a press or a key says so, with "Retry".
  // Returns the function that lets the grip go: it ends a drag, whose width stays, and says whether the grip was alive.
  const bindGrip = (grip: HTMLElement, alive = false): (() => boolean) => {
    const ends: (() => void)[] = [];
    const listen = (target: HTMLElement, type: string, run: (event: Event) => void) => {
      target.addEventListener(type, run);
      ends.push(() => target.removeEventListener(type, run));
    };
    let gone = false;
    let handle: GripHandle | undefined;
    // the press that still holds; a press that was let go before the load is not run, nor one a later press replaced
    let held: PointerEvent | undefined;
    const bind = (parts: Live) => {
      if (!gone) handle ??= parts.bindGrip(grip);
      return handle;
    };
    const ahead = () => void load().then(bind, () => {});
    if (grip === seam) wakeSeam = ahead;
    listen(grip, "pointerenter", ahead);
    listen(grip, "focus", ahead);
    listen(grip, "pointerdown", (event) => {
      if (handle || !(event instanceof PointerEvent) || event.button !== 0 || !event.isPrimary) return;
      // no text selection while it loads; the grip keeps the pointer, so its release comes here wherever it happens
      event.preventDefault();
      held = event;
      grip.setPointerCapture?.(event.pointerId);
      void withLive(bind)
        .then((live) => {
          if (held === event) live?.press(event);
        })
        .catch(() => {});
    });
    const release = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerId === held?.pointerId) held = undefined;
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) listen(grip, type, release);
    listen(grip, "keydown", (event) => {
      if (handle || !(event instanceof KeyboardEvent)) return;
      const key = resizeKey(event, true);
      if (key === undefined || key === "Escape") return;
      // Claim the key now. Give only the grip a fresh copy, so it sees the modifiers but not our own preventDefault.
      event.preventDefault();
      void withLive(bind)
        .then((live) => {
          if (document.activeElement === grip) live?.key(new KeyboardEvent("keydown", event));
        })
        .catch(() => {});
    });
    // a tap beside a line between two column heads sorts by the heading under it, also before the line is alive
    listen(grip, "click", (event) => {
      if (handle || !(event instanceof MouseEvent)) return;
      void withLive(bind)
        .then((live) => live?.click?.(event))
        .catch(() => {});
    });
    if (alive) ahead();
    return () => {
      const live = handle;
      gone = true;
      handle = undefined;
      for (const end of ends) end();
      live?.stop();
      return live !== undefined;
    };
  };
  /** Holds the grip of a seam in its place and alive, and its values at its column's width (see `bindGrip`). */
  const holdGrip = (grip: HTMLElement, alive?: boolean): (() => boolean) => {
    // the line beside another column may have moved this one's: the grip says its width, also before its first use
    const columns = new ResizeObserver(schedule);
    for (const box of boxesOf(grip.closest(".k2-seam")?.parentElement ?? element)) columns.observe(box);
    const untrack = trackGrip(grip, () => {
      const pane = grip.parentElement && seamPane(grip.parentElement);
      return (pane && standing(pane)) || undefined;
    });
    const letGo = bindGrip(grip, alive);
    return () => {
      columns.disconnect();
      untrack();
      return letGo();
    };
  };

  // A workspace Solid renders keeps its grips and folds itself; the server's need them from here.
  if (!rendered) {
    const hold = (grips: Iterable<HTMLElement>, held: typeof holdGrip) => {
      for (const grip of grips) {
        const letGo = held(grip);
        stops.push(() => void letGo());
      }
    };
    // a column that an island draws comes alive later, is drawn anew or is empty for a while: the grips beside it
    // follow it (split-lines.ts); loaded only for such a page
    const followed = own<HTMLElement>(element, ".k2-split").filter((split) => split.querySelector(`:scope > :is(${island})`));
    const following = (grip: HTMLElement) => followed.some((split) => grip.parentElement?.parentElement === split);
    const seams = own<HTMLElement>(element, "[data-k2-grip]");
    hold(
      seams.filter((grip) => !following(grip)),
      holdGrip,
    );
    hold(own<HTMLElement>(element, ".k2-cgrip"), bindGrip);
    if (followed.length > 0)
      void import("./split-lines").then(
        ({ followLines }) => {
          if (!stopped) for (const split of followed) stops.push(followLines(split, holdGrip));
        },
        // without it each grip still moves the column that stands beside it at its first use
        () => {
          if (!stopped) hold(seams.filter(following), holdGrip);
        },
      );
    for (const button of own<HTMLElement>(element, ".k2-nav [data-fold][aria-controls]")) stops.push(bindFold(button));
    // a head that scrolls away (`Pane headScrolls`) says when it has gone; loaded only for such a page
    const rolling = own<HTMLElement>(element, ".k2-pane[data-head-scrolls]");
    if (rolling.length > 0)
      void import("./pane-head-scroll").then(({ watchHeadScroll }) => {
        if (!stopped) for (const pane of rolling) stops.push(watchHeadScroll(pane));
      });
    // a table's headings stay in view by what its place has room for; loaded only for such a page
    const tables = own<HTMLElement>(element, ".k2-table-scroll");
    if (tables.length > 0)
      void import("./table-room").then(({ watchTableRoom }) => {
        if (!stopped) for (const table of tables) stops.push(watchTableRoom(table).stop);
      });
    // a ProgressTray in the server's markup takes its place on the floating stack; loaded only for such a page
    const working = own<HTMLElement>(element, ".k2-tray");
    if (working.length > 0)
      void import("./tray-stack").then(({ placeTray }) => {
        if (!stopped) for (const tray of working) stops.push(placeTray(tray));
      });
  }

  return () => {
    stopped = true;
    dropWaiting(element);
    for (const answer of waiting) answer(false);
    waiting.clear();
    for (const stop of stops.splice(0).reverse()) stop();
    host.remove();
    Reflect.deleteProperty(element, confirmKey);
    Reflect.deleteProperty(element, attached);
  };
};

/**
 * Narrows the sidebar of the page's first workspace that has the rail (`collapsible`) to its symbols, or opens it again,
 * as its seam and Mod+Alt+S do; `onSidebarCollapsedChange` hears the change. For a command of the page, such as "Narrow
 * navigation" in a search. Returns false when no attached workspace has the rail, or its columns leave the sidebar no
 * more room than it, or it does not stand (the phone).
 */
export const toggleWorkspaceSidebar = (root?: ParentNode): boolean => {
  if (typeof document === "undefined") return false;
  for (const element of (root ?? document).querySelectorAll("[data-k2-workspace]")) {
    const toggle: unknown = Reflect.get(element, sidebarKey);
    if (typeof toggle === "function") return Boolean(toggle());
  }
  return false;
};

/**
 * Attaches every Workspace of the page that is not inside an island (those attach themselves). The frame entry of a
 * page calls it once, after the page is there: in Cloud the `ui: "v2"` layout does; a standalone app writes a
 * `.client.tsx` with `onMount(() => onCleanup(attachWorkspaces()))` and renders it once on the page. Its options also
 * reach the Workspaces that islands render, such as `onSidebarCollapsedChange` for their collapsed sidebar.
 */
export const attachWorkspaces = (options: AttachOptions = {}, root: ParentNode = document): (() => void) => {
  const stops = [...root.querySelectorAll<HTMLElement>("[data-k2-workspace]")]
    .filter((element) => !element.closest(island))
    .map((element) => attachWorkspace(element, options));
  // a Workspace in an island attaches itself, and hands its changes to the same options
  const untold = pageOptions();
  Reflect.set(document, pageKey, options);
  if (typeof untold === "boolean") options.onSidebarCollapsedChange?.(untold);
  return () => {
    for (const stop of stops) stop();
    if (pageOptions() === options) Reflect.deleteProperty(document, pageKey);
  };
};
