import { Link } from "@k2b/ssr/nav";
import { onCleanup, onMount, Show } from "solid-js";
import { isServer, render } from "solid-js/web";
import { type ToasterParts, type ToastInput, type ToastKind, useToaster } from "./behavior/toast";
import { Icon } from "./marks";
import { type OverlayMessages, useOverlayMessages } from "./overlay-messages";
import { tipText } from "./tips";
import { hostKey, pageToaster } from "./toast-host";
import { liftAboveBars, measureToasts } from "./tray-stack";

export type ToastOptions = {
  /**
   * A short head over the sentence, 1–4 words without a full stop, such as "2 Paare zugeordnet", where the sentence then
   * says what follows from it ("Ein Rest steht oben."). Assistive technology reads the head first, then the sentence.
   * Without it the toast is its one sentence.
   */
  title?: string;
  /**
   * Takes the deed back: the toast offers "Undo" and runs this when pressed. While it stands, Ctrl+Z (⌘Z) presses the
   * Undo of the newest such toast too, unless the person types in a field or works in a dialog.
   */
  undo?: () => unknown;
  /** `ok` for a deed that worked, `bad` for one that failed (announced at once). Without it the toast only reports. */
  status?: "ok" | "bad";
  /** Runs a failed deed again: the toast offers "Erneut versuchen" instead of "Undo". Give it with `status: "bad"`. */
  retry?: () => unknown;
  /**
   * Another deed the toast offers under its own words: `onClick` runs it, such as "Anzeigen"; `href` makes it a link
   * that leads to what the deed made, such as "Zum Ziel" after a move to another space. Pressing either closes the
   * toast. A toast offers one action. `retry` takes precedence over `undo`, which takes precedence over this action.
   */
  action?: { label: string; onClick: () => unknown; href?: never } | { label: string; href: string; onClick?: never };
  /**
   * With `retry`, `undo` or `status: "bad"`: stays until it is closed (its close button, Escape, a swipe) or its button
   * is pressed, instead of five seconds, for a deed that carries input the person would otherwise lose, such as a text
   * whose dialog has closed, or for a failure that only this toast tells, such as the names of files that did not
   * arrive. Closing it runs nothing. Without one of them it is ignored. It still goes with the page's Workspace or the
   * caller that owns it.
   */
  keep?: boolean;
};

/** Shows a toast; returns its id. */
export type ShowToast = {
  (message: string, options?: ToastOptions): string;
  /** Closes this toast without running its action; a gone or unknown id does nothing. */
  dismiss: (id: string) => void;
};

/** Pair every message with a sign. A plain report makes no claim of success. */
const statusIcon = (type: ToastKind) =>
  type === "success"
    ? ({ name: "circle-check", tone: "ok" } as const)
    : type === "error"
      ? ({ name: "alert-circle", tone: "bad" } as const)
      : ({ name: "info-circle", tone: "muted" } as const);

/**
 * Core keeps the region in the top layer as an open popover all the time, so toasts stand above any dialog. An empty
 * open popover would take Escape from the page, though: a page that lets an open popover answer Escape first (Mail
 * closing its reader) would never get it. So the region is open only while it shows a toast: opening an empty region
 * is cancelled, the first toast opens it, the last one leaving closes it. Core's own raising re-opens only regions that
 * are open, so it never opens an empty one.
 */
const openWhileShowing = (region: HTMLElement) => {
  if (typeof MutationObserver === "undefined") return;
  const showing = () => region.querySelector('[data-slot="toast"]') !== null;
  region.addEventListener("beforetoggle", (event) => {
    if ("newState" in event && event.newState === "open" && !showing()) event.preventDefault();
  });
  const sync = () => {
    if (!region.isConnected || !region.hasAttribute("popover")) return;
    const open = region.matches(":popover-open");
    try {
      if (showing() && !open) region.showPopover();
      else if (!showing() && open) region.hidePopover();
    } catch {
      // a region that left the page in between has nothing to show
    }
  };
  new MutationObserver(sync).observe(region, { childList: true, subtree: true, attributes: true, attributeFilter: ["popover"] });
};

/** An action's address as something `Show` holds: an empty address is one too (this page), so it never becomes a button. */
const linkOf = (href: string | undefined) => (href === undefined ? undefined : { href });

/**
 * Ctrl+Z (⌘Z on a Mac) presses the Undo of the newest toast that offers one (the region lists it first) while it
 * stands; not where the person types or in a dialog, where their own Undo answers.
 */
const undoByKey = (region: HTMLElement) => (event: KeyboardEvent) => {
  const target = event.target;
  if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey) return;
  if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey)) return;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest("input,textarea,select,[role=textbox],[role=combobox],dialog,[role=dialog],[role=alertdialog]"))
  )
    return;
  const undo = region.querySelector<HTMLElement>("[data-undo] button");
  if (!undo) return;
  event.preventDefault();
  undo.click();
};

/** The toasts of one owner at the bottom right, newest closest to the bottom, at most three; nothing moves when one comes. */
const ToastRegion = (props: { parts: ToasterParts; host?: (element: HTMLElement) => void }) => {
  const { Region, Toast, Title, Description, Action, Close } = props.parts;
  let region: HTMLElement | undefined;
  // its height is room the phone's tray leaves above itself; on a wide screen it rises above the bars at the bottom of
  // a column (tray-stack.ts)
  onMount(() => {
    if (!region) return;
    onCleanup(measureToasts(region));
    onCleanup(liftAboveBars(region));
    const onKey = undoByKey(region);
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });
  return (
    <Region
      class="k2-ui k2-toasts"
      data-theme="light"
      data-k2-part="Toast"
      data-k2-toaster={props.host ? "" : undefined}
      ref={(element: HTMLElement) => {
        props.host?.(element);
        openWhileShowing(element);
        region = element;
      }}
      side="bottom"
      align="end"
      maxVisible={3}
      toast={(view) => (
        <Toast
          id={view().id}
          class="k2-toast"
          data-type={view().type}
          data-compact={!view().cancelLabel ? "" : undefined}
          data-titled={view().description !== undefined ? "" : undefined}
          data-undo={view().undo ? "" : undefined}
        >
          <Icon name={statusIcon(view().type).name} tone={statusIcon(view().type).tone} />
          {/* with a head (`title`) the sentence is the toast's description: both are read, the head first */}
          <Show
            when={view().description !== undefined}
            fallback={
              <Title id={view().id} class="k2-toast-text">
                {view().title}
              </Title>
            }
          >
            <div class="k2-toast-text">
              <Title id={view().id} class="k2-toast-title">
                {view().title}
              </Title>
              <Description id={view().id} class="k2-toast-description">
                {view().description}
              </Description>
            </div>
          </Show>
          <Show when={view().actionLabel}>
            {(label) => (
              <Show
                when={linkOf(view().actionHref)}
                fallback={
                  <Action id={view().id} class="k2-btn" data-variant="text">
                    <span class="k2-btn-label">{label()}</span>
                  </Action>
                }
              >
                {/* a way somewhere is a link (opens in a new tab, shows its address); it closes the toast it leaves */}
                {(link) => (
                  <Link class="k2-btn" data-variant="text" href={link().href} onClick={() => props.parts.toaster.dismiss(view().id)}>
                    <span class="k2-btn-label">{label()}</span>
                  </Link>
                )}
              </Show>
            )}
          </Show>
          {/* Closing never runs the action. Compact acknowledgements have no controls. */}
          <Show when={view().cancelLabel}>
            {(label) => (
              <Close id={view().id} class="k2-btn" data-variant="text" data-icon-only="" aria-label={label()} data-k2-tip={tipText()}>
                <Icon name="x" />
              </Close>
            )}
          </Show>
        </Toast>
      )}
    />
  );
};

/** `id` (internal): the id a toast shown before the toaster loaded was promised (see `attachWorkspace`). */
const showOf = (parts: ToasterParts, t: () => OverlayMessages, reports = new Map<string, string>(), owned?: Set<string>) => {
  const add = (input: ToastInput, report?: string) => {
    const id = parts.toaster.show({
      ...input,
      onDismiss: () => {
        owned?.delete(id);
        if (report && reports.get(report) === id) reports.delete(report);
      },
    });
    owned?.add(id);
    if (report) reports.set(report, id);
    return id;
  };
  return (message: string, options: ToastOptions = {}, id?: string): string => {
    const undo = options.undo;
    const retry = options.retry;
    const other = options.action;
    const type = options.status === "bad" ? "error" : options.status === "ok" ? "success" : "default";
    if (!options.title && type !== "error" && !retry && !undo && !other) {
      const key = `${type}:${message}`;
      const previous = reports.get(key);
      if (previous) parts.toaster.dismiss(previous);
      return add({ id, title: message, type }, key);
    }
    return add({
      id,
      ...(options.title ? { title: options.title, description: message } : { title: message }),
      type,
      cancel: { label: t().close },
      duration: options.keep && (retry || undo || type === "error") ? Number.POSITIVE_INFINITY : undefined,
      action: retry
        ? { label: t().retry, onAction: retry }
        : undo
          ? { label: t().undo, onAction: undo, undo: true }
          : other && ("href" in other ? { label: other.label, href: other.href } : { label: other.label, onAction: other.onClick }),
    });
  };
};

/**
 * The one toaster of a Workspace and its region (internal; `Workspace` renders it once): every `useToast` on the
 * page shows its toasts here, also one called above the Workspace in the screen that renders it.
 */
export const Toasts = () => {
  const t = useOverlayMessages();
  const parts = useToaster();
  const show = Object.assign(showOf(parts, t), { dismiss: (id: string) => parts.toaster.dismiss(id) });
  return <ToastRegion parts={parts} host={(element) => Reflect.set(element, hostKey, show)} />;
};

// Two islands can load separate copies of the library. One region per document keeps their toasts in
// one order, so only the newest Undo answers the keyboard. A Workspace supplies its own region.
const detached = Symbol.for("k2b.ui.v2.detachedToasts");
const mountDetached = (parts: ToasterParts) => {
  const host = document.createElement("div");
  host.className = "k2-ui";
  host.style.display = "contents";
  document.body.append(host);
  const stop = render(() => <ToastRegion parts={parts} />, host);
  return {
    parts,
    reports: new Map<string, string>(),
    callers: 0,
    dispose() {
      stop();
      host.remove();
    },
  };
};

const joinDetached = (parts: ToasterParts, t: () => OverlayMessages) => {
  const page: Document & { [detached]?: ReturnType<typeof mountDetached> } = document;
  page[detached] ??= mountDetached(parts);
  const region = page[detached];
  region.callers++;
  const owned = new Set<string>();
  const dismiss = region.parts.toaster.dismiss;
  return {
    show: showOf(region.parts, t, region.reports, owned),
    dismiss,
    leave() {
      for (const id of owned) dismiss(id);
      if (--region.callers === 0) {
        delete page[detached];
        region.dispose();
      }
    },
  };
};

/**
 * The toast of the page: one sentence (`title` puts a short head over it) at the bottom for five seconds (`keep`: until closed); hovering or focusing it
 * pauses the time, a swipe or Escape closes it (a title, action or error adds a close button). `undo` adds "Undo", `retry` "Try again", `action` a deed or a link of
 * its own. A toast reports a deed; it never replaces an error at its place (something that failed to load is `Failed`, something to fix is a
 * `Notice`).
 *
 * It shows in the region of the page's `Workspace`. Without one, callers share the stack at the end of the page.
 * Each caller takes its own messages away when it leaves.
 */
export const useToast = (): ShowToast => {
  const t = useOverlayMessages();
  const parts = useToaster();
  if (isServer) return Object.assign(showOf(parts, t), { dismiss: parts.toaster.dismiss });
  let standalone: ReturnType<typeof joinDetached> | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    standalone?.leave();
    standalone = undefined;
  });
  const show = (message: string, options?: ToastOptions) => {
    const page = pageToaster();
    if (page) return page(message, options);
    if (disposed) return "";
    standalone ??= joinDetached(parts, t);
    return standalone.show(message, options);
  };
  return Object.assign(show, {
    dismiss: (id: string) => {
      pageToaster()?.dismiss(id);
      standalone?.dismiss(id);
    },
  });
};

/** Shows through an owner-scoped detached region for a lazy caller, cleaned up with that owner. Internal to v2. */
export const showDetachedToast = (message: string, options: ToastOptions, state: { show?: ShowToast }): string => {
  state.show ??= useToast();
  return state.show(message, options);
};
