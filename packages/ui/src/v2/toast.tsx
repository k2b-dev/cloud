import { onCleanup, onMount, Show } from "solid-js";
import { isServer, render } from "solid-js/web";
import { type ToasterParts, type ToastKind, type ToastView, useToaster } from "./behavior/toast";
import { Icon } from "./marks";
import { type OverlayMessages, useOverlayMessages } from "./overlay-messages";
import { hostKey, pageToaster } from "./toast-host";
import { liftAboveColumnBars, measureToasts } from "./tray-stack";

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
   * toast. A toast has one button: `retry` comes first, then `undo`, then this.
   */
  action?: { label: string; onClick: () => unknown; href?: never } | { label: string; href: string; onClick?: never };
  /**
   * With `retry` or `undo`: stays until it is closed (its close button, Escape, a swipe) or its button is pressed,
   * instead of five seconds, for a deed that carries input the person would otherwise lose, such as a text whose dialog
   * has closed. Closing it runs nothing. Without one of them it is ignored. It still goes with the page's Workspace or
   * the caller that owns it.
   */
  keep?: boolean;
};

/** Shows a toast; returns its id. */
export type ShowToast = {
  (message: string, options?: ToastOptions): string;
  /** Closes this toast without running its action; a gone or unknown id does nothing. */
  dismiss: (id: string) => void;
};

/** The sign of a toast that reports a deed that worked or failed. */
const statusIcon = (type: ToastKind) =>
  type === "success"
    ? ({ name: "circle-check", tone: "ok" } as const)
    : type === "error"
      ? ({ name: "alert-triangle", tone: "bad" } as const)
      : undefined;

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

/** Typing goes on here: a field, a text that can be edited, or a widget that takes keys itself; its own Undo wins. */
const typingIn = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select, [role='textbox'], [role='combobox']") !== null);

/**
 * Ctrl+Z (⌘Z on a Mac) presses the Undo of the newest toast that offers one, as long as it stands: not while the
 * person types, where the field's own Undo answers, and not from a dialog, which covers the page the deed was done on.
 */
const undoByKey = (undoable: Set<{ view: () => ToastView; press: () => void }>) => (event: KeyboardEvent) => {
  if (event.defaultPrevented || event.repeat || event.isComposing) return;
  if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
  if (typingIn(event.target)) return;
  if (event.target instanceof Element && event.target.closest("dialog, [role='dialog'], [role='alertdialog']")) return;
  let newest: { view: () => ToastView; press: () => void } | undefined;
  for (const toast of undoable) if (toast.view().undo && (!newest || toast.view().index < newest.view().index)) newest = toast;
  if (!newest) return;
  event.preventDefault();
  newest.press();
};

/** The toasts of one owner at the bottom in the middle, newest on top, at most three; nothing moves when one comes. */
const ToastRegion = (props: { parts: ToasterParts; host?: (element: HTMLElement) => void }) => {
  const { Region, Toast, Title, Description, Action, Close } = props.parts;
  let region: HTMLElement | undefined;
  /** The toasts the region shows, each with a way to press its action. */
  const shown = new Set<{ view: () => ToastView; press: () => void }>();
  // its height is room the phone's tray leaves above itself; on a wide screen it rises above the bars at the bottom of
  // a column (tray-stack.ts)
  onMount(() => {
    if (!region) return;
    onCleanup(measureToasts(region));
    onCleanup(liftAboveColumnBars(region));
    const onKey = undoByKey(shown);
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });
  return (
    <Region
      class="k2-toasts"
      data-k2-part="Toast"
      data-k2-toaster={props.host ? "" : undefined}
      ref={(element: HTMLElement) => {
        props.host?.(element);
        openWhileShowing(element);
        region = element;
      }}
      side="bottom"
      align="center"
      maxVisible={3}
      toast={(view) => {
        let action: HTMLElement | undefined;
        const entry = { view, press: () => action?.click() };
        shown.add(entry);
        onCleanup(() => shown.delete(entry));
        return (
          <Toast id={view().id} class="k2-toast" data-type={view().type} data-titled={view().description !== undefined ? "" : undefined}>
            <Show when={statusIcon(view().type)}>{(icon) => <Icon name={icon().name} tone={icon().tone} />}</Show>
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
                <Description id={view().id}>{view().description}</Description>
              </div>
            </Show>
            <Show when={view().actionLabel}>
              {(label) => (
                <Show
                  when={linkOf(view().actionHref)}
                  fallback={
                    <Action
                      id={view().id}
                      class="k2-btn"
                      data-variant="text"
                      ref={(element: HTMLElement) => {
                        action = element;
                      }}
                    >
                      <span class="k2-btn-label">{label()}</span>
                    </Action>
                  }
                >
                  {/* a way somewhere is a link (opens in a new tab, shows its address); it closes the toast it leaves */}
                  {(link) => (
                    <a class="k2-btn" data-variant="text" href={link().href} onClick={() => props.parts.toaster.dismiss(view().id)}>
                      <span class="k2-btn-label">{label()}</span>
                    </a>
                  )}
                </Show>
              )}
            </Show>
            {/* a kept toast (`keep`) closes by pointer and touch too, not only by Escape or a swipe; closing runs nothing */}
            <Show when={view().cancelLabel}>
              {(label) => (
                <Close id={view().id} class="k2-btn" data-variant="text" data-icon-only="" aria-label={label()} title={label()}>
                  <Icon name="x" />
                </Close>
              )}
            </Show>
          </Toast>
        );
      }}
    />
  );
};

/** `id` (internal): the id a toast shown before the toaster loaded was promised (see `attachWorkspace`). */
const showOf =
  (parts: ToasterParts, t: () => OverlayMessages) =>
  (message: string, options: ToastOptions = {}, id?: string): string => {
    const undo = options.undo;
    const retry = options.retry;
    const other = options.action;
    return parts.toaster.show({
      id,
      ...(options.title ? { title: options.title, description: message } : { title: message }),
      type: options.status === "bad" ? "error" : options.status === "ok" ? "success" : "default",
      // only a toast with Retry or Undo is kept: a report alone never stays on the page; a kept one has a close button
      ...(options.keep && (retry || undo) ? { duration: Number.POSITIVE_INFINITY, cancel: { label: t().close } } : {}),
      action: retry
        ? { label: t().retry, onAction: retry }
        : undo
          ? { label: t().undo, onAction: undo, undo: true }
          : other && ("href" in other ? { label: other.label, href: other.href } : { label: other.label, onAction: other.onClick }),
    });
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

/**
 * The toast of the page: one sentence (`title` puts a short head over it) at the bottom for five seconds (`keep`: until closed); hovering or focusing it
 * pauses the time, a swipe or Escape closes it (a kept one also has a close button). `undo` adds "Undo", `retry` "Try again", `action` a deed or a link of
 * its own. A toast reports a deed; it never replaces an error at its place (something that failed to load is `Failed`, something to fix is a
 * `Notice`).
 *
 * It shows in the region of the page's `Workspace`. Without one, the caller owns a toaster of its own, and its
 * region goes to the end of the page with the first toast, in a v2 scope of its own, until the caller goes.
 */
export const useToast = (): ShowToast => {
  const t = useOverlayMessages();
  const parts = useToaster();
  const own = showOf(parts, t);
  let dispose: (() => void) | undefined;
  onCleanup(() => dispose?.());
  const show = (message: string, options?: ToastOptions) => {
    const page = isServer ? undefined : pageToaster();
    if (page) return page(message, options);
    if (!isServer && !dispose) {
      const host = document.createElement("div");
      host.className = "k2-ui";
      host.style.display = "contents";
      document.body.append(host);
      const stop = render(() => <ToastRegion parts={parts} />, host);
      dispose = () => {
        stop();
        host.remove();
      };
    }
    return own(message, options);
  };
  return Object.assign(show, {
    dismiss: (id: string) => {
      if (!isServer) pageToaster()?.dismiss(id);
      parts.toaster.dismiss(id);
    },
  });
};

/** Shows through an owner-scoped detached region for a lazy caller, cleaned up with that owner. Internal to v2. */
export const showDetachedToast = (message: string, options: ToastOptions, state: { show?: ShowToast }): string => {
  state.show ??= useToast();
  return state.show(message, options);
};
