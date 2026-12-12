import { afterEach, expect, jest, mock, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

if (isServer) test.skip("requires browser conditions and solid-dom-preload", () => {});
else {
  const bootstrap = createDomTestHarness();
  const { createPanelFrameHost, PANEL_READY_TIMEOUT_MS } = await import("./panel-frame-host");
  bootstrap.cleanup();
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  test("remount rejects the old window, and a disposed owner cannot remove an adopted frame or fire its timer", () => {
    jest.useFakeTimers();
    const dom = createDomTestHarness();
    const onReady = mock(() => {});
    const onStateChange = mock((_state: string) => {});
    const options = {
      container: dom.root,
      locale: "en",
      onReady,
      onStateChange,
      onClose: () => {},
      onSearch: () => {},
      onNavigate: () => {},
      canNavigate: () => true,
    };
    const first = createPanelFrameHost(options);
    first.mount({ href: "/app/fixture/old", provider: "fixture", title: "Old" });
    const stale = first.frame!.contentWindow;
    first.mount({ href: "/app/fixture/new", provider: "fixture", title: "New" });
    const event = new Event("message");
    Object.defineProperties(event, {
      source: { value: stale },
      origin: { value: location.origin },
      data: { value: { type: "cloud.panel.ready", v: 1, provider: "fixture" } },
    });
    window.dispatchEvent(event);
    expect(onReady).not.toHaveBeenCalled();
    expect(first.frame!.className).toBe("");
    expect(first.frame!.hasAttribute("data-cloud-panel-frame")).toBe(false);
    const retained = first.frame!;
    first.dispose({ keepFrame: true });
    const next = createPanelFrameHost({ ...options, initialFrame: { element: retained, provider: "fixture" } });
    cleanup = () => {
      next.dispose();
      dom.cleanup();
    };
    const states = onStateChange.mock.calls.length;
    first.unload();
    jest.advanceTimersByTime(PANEL_READY_TIMEOUT_MS);
    expect(onStateChange.mock.calls.length).toBe(states);
    expect(next.frame).toBe(retained);
    expect(retained.isConnected).toBe(true);
  });

  test("independent owners accept only their own frame and dispose their protocol and frame", () => {
    const dom = createDomTestHarness();
    dom.root.innerHTML = "<section><div id='first'></div></section><section><div id='second'></div></section>";
    const create = (id: string) => {
      const onClose = mock(() => {});
      const onSearch = mock(() => {});
      const onNavigate = mock((_url: URL) => {});
      const onReady = mock(() => {});
      const host = createPanelFrameHost({
        container: document.getElementById(id)!,
        locale: "en",
        onStateChange: () => {},
        onReady,
        onClose,
        onSearch,
        onNavigate,
        canNavigate: () => true,
      });
      host.mount({ provider: "fixture", href: "/app/fixture/panel", title: id });
      return { host, onClose, onSearch, onNavigate, onReady };
    };
    const first = create("first");
    const second = create("second");
    cleanup = () => {
      first.host.dispose();
      second.host.dispose();
      dom.cleanup();
    };
    const message = (source: Window | null | undefined, data: unknown, origin = location.origin) => {
      const event = new Event("message");
      Object.defineProperties(event, { data: { value: data }, source: { value: source }, origin: { value: origin } });
      window.dispatchEvent(event);
    };
    const source = first.host.frame!.contentWindow;
    message(source, { type: "cloud.panel.ready", v: 1, provider: "fixture" });
    expect(first.onReady).toHaveBeenCalledTimes(1);
    expect(second.onReady).not.toHaveBeenCalled();
    message(source, { type: "cloud.panel.close", v: 1 }, "https://elsewhere.test");
    message(source, { type: "cloud.panel.close", v: 1, extra: true });
    expect(first.onClose).not.toHaveBeenCalled();

    const veto = (event: Event) => {
      (event as CustomEvent<{ allowed: boolean }>).detail.allowed = false;
    };
    source!.addEventListener("cloud.panel.before-leave", veto);
    message(source, { type: "cloud.panel.close", v: 1 });
    message(source, { type: "cloud.panel.navigate", v: 1, href: `${location.origin}/app/fixture/other` });
    expect(first.onClose).not.toHaveBeenCalled();
    expect(first.onNavigate).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[data-cloud-panel-leave='blocked']")).toHaveLength(1);
    expect(second.onClose).not.toHaveBeenCalled();
    source!.removeEventListener("cloud.panel.before-leave", veto);
    message(source, { type: "cloud.panel.close", v: 1 });
    expect(first.onClose).toHaveBeenCalledTimes(1);
    message(source, { type: "cloud.panel.navigate", v: 1, href: `${location.origin}/app/fixture/other` });
    expect(first.onNavigate).toHaveBeenCalledTimes(1);
    message(source, { type: "cloud.panel.search", v: 1 });
    expect(first.onSearch).toHaveBeenCalledTimes(1);
    expect(second.onSearch).not.toHaveBeenCalled();
    first.host.dispose();
    expect(document.querySelector("#first iframe")).toBeNull();
    expect(second.host.frame?.isConnected).toBe(true);
    message(source, { type: "cloud.panel.search", v: 1 });
    expect(first.onSearch).toHaveBeenCalledTimes(1);
    message(second.host.frame?.contentWindow, { type: "cloud.panel.search", v: 1 });
    expect(second.onSearch).toHaveBeenCalledTimes(1);
  });
}
