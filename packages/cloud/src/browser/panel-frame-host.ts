import { LocaleProvider } from "@k2b/ui";
import { createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import PanelLeaveNotice from "./PanelLeaveNotice";
import { panelCanLeave } from "./panel-leave";
import {
  isPanelCloseMessage,
  isPanelConsentAskMessage,
  isPanelNavigateMessage,
  isPanelReadyMessage,
  isPanelSearchMessage,
} from "./panel-messages";

export const PANEL_READY_TIMEOUT_MS = 10_000;
type FrameState = "closed" | "loading" | "ready" | "failed";
type FramePage = { href: string; provider: string; title: string };

/** One owner's same-origin PanelLayout frame, readiness and synchronous leave protocol. */
export function createPanelFrameHost(options: {
  container: HTMLElement;
  locale: string;
  onStateChange: (state: FrameState) => void;
  onReady: () => void;
  onClose: () => void;
  onNavigate: (url: URL) => void;
  onSearch: () => void;
  canNavigate: () => boolean;
  onConsentAsk?: () => void;
}) {
  let frame = options.container.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]");
  let provider = frame?.dataset.cloudPanelFrame;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const [leaveBlocked, setLeaveBlocked] = createSignal(false);
  const leaveHost = document.createElement("div");
  options.container.before(leaveHost);
  const disposeLeave = render(
    () =>
      createComponent(LocaleProvider, {
        locale: options.locale,
        get children() {
          return createComponent(PanelLeaveNotice, {
            get blocked() {
              return leaveBlocked();
            },
            locale: options.locale,
            resume: () => {
              setLeaveBlocked(false);
              frame?.focus();
            },
          });
        },
      }),
    leaveHost,
  );
  const transitionTo = (action: () => void) => {
    if (disposed) return;
    const target = frame?.contentWindow;
    if (target && !panelCanLeave(target)) {
      setLeaveBlocked(true);
      return;
    }
    setLeaveBlocked(false);
    action();
  };
  const clearTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const loading = (waitForReady = true) => {
    if (disposed) return;
    clearTimer();
    options.onStateChange("loading");
    if (waitForReady) timer = setTimeout(() => options.onStateChange("failed"), PANEL_READY_TIMEOUT_MS);
  };
  const markReady = () => {
    clearTimer();
    options.onStateChange("ready");
    options.onReady();
  };
  const unload = () => {
    clearTimer();
    frame?.remove();
    frame = null;
    provider = undefined;
    options.onStateChange("closed");
  };
  const mount = (page: FramePage) => {
    if (disposed) return;
    frame?.remove();
    frame = null;
    provider = page.provider;
    const url = new URL(page.href, location.origin);
    if (url.origin !== location.origin) {
      clearTimer();
      options.onStateChange("failed");
      return;
    }
    frame = document.createElement("iframe");
    frame.className = "cloud-panel__frame";
    frame.title = page.title;
    frame.dataset.cloudPanelFrame = page.provider;
    frame.src = url.href;
    loading();
    options.container.append(frame);
  };
  const message = (event: MessageEvent<unknown>) => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin) return;
    if (provider && isPanelReadyMessage(event.data, provider)) markReady();
    else if (isPanelCloseMessage(event.data)) transitionTo(options.onClose);
    else if (isPanelConsentAskMessage(event.data)) options.onConsentAsk?.();
    else if (isPanelNavigateMessage(event.data)) {
      if (!URL.canParse(event.data.href)) return;
      const url = new URL(event.data.href, location.origin);
      if (url.origin !== location.origin || !options.canNavigate()) return;
      transitionTo(() => options.onNavigate(url));
    } else if (isPanelSearchMessage(event.data)) options.onSearch();
  };
  window.addEventListener("message", message);
  return {
    get frame() {
      return frame;
    },
    transitionTo,
    loading,
    mount,
    unload,
    // An SSR frame may have announced ready before this owner installed its listener.
    checkReadiness: () => {
      if (disposed) return;
      if (provider && frame?.contentDocument?.documentElement?.dataset.cloudPanelReady === provider) markReady();
      else loading();
    },
    dispose: (options?: { keepFrame?: boolean }) => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("message", message);
      clearTimer();
      disposeLeave();
      leaveHost.remove();
      if (!options?.keepFrame) unload();
    },
  };
}
