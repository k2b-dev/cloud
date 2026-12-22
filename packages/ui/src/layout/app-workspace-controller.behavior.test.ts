import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Window as HappyWindow } from "happy-dom";
import {
  APP_WORKSPACE_DETAIL_CLOSE_EVENT,
  APP_WORKSPACE_DETAIL_OPEN_EVENT,
  APP_WORKSPACE_DETAIL_STEP_EVENT,
  APP_WORKSPACE_SIDEBAR_HIDE_EVENT,
  installAppWorkspaceController,
  parkWorkspaceDetailDrawers,
} from "./app-workspace-controller";
import {
  APP_WORKSPACE_DETAIL_DEFAULT,
  APP_WORKSPACE_MAIN_MIN,
  APP_WORKSPACE_SIDEBAR_COLLAPSED,
  fitAppWorkspacePaneSizes,
} from "./app-workspace-state";

type Frame = (time: number) => void;
type Rect = { height: number; width: number };

let window: HappyWindow;
let frames: Map<number, Frame>;
let frameId = 0;
let resizeObservers: TestResizeObserver[];
const previousGlobals = new Map<PropertyKey, PropertyDescriptor | undefined>();
const globalKeys = [
  "window",
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "PointerEvent",
  "MouseEvent",
  "TouchEvent",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "FocusEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

class TestResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {
    resizeObservers.push(this);
  }

  observe() {}
  unobserve() {}
  disconnect() {}

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const setRect = (element: Element, rect: Rect) => {
  setDynamicRect(element, () => rect);
};

const setDynamicRect = (element: Element, readRect: () => Rect) => {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => {
      const rect = readRect();
      return {
        bottom: rect.height,
        height: rect.height,
        left: 0,
        right: rect.width,
        toJSON: () => ({}),
        top: 0,
        width: rect.width,
        x: 0,
        y: 0,
      };
    },
  });
};

const flushFrames = () => {
  const pending = [...frames.values()];
  frames.clear();
  pending.forEach((callback) => callback(0));
};

const workspace = (
  options: { collapsible?: boolean; height?: number; hideable?: boolean; resizable?: boolean; sidebarWidth?: number; width?: number } = {},
) => {
  const root = document.createElement("div");
  root.dataset.k2bAppWorkspace = "";
  // Happy DOM does not evaluate the stylesheet's container queries.
  root.style.setProperty("--k2b-workspace-level-class", (options.width ?? 1000) >= 1280 ? "3" : "2");

  root.dataset.workspaceResizable = options.resizable === false ? "false" : "true";
  setRect(root, { height: options.height ?? 700, width: options.width ?? 1000 });

  const sidebar = document.createElement("aside");
  sidebar.className = "k2b-app-workspace__sidebar";
  sidebar.style.setProperty("--k2b-workspace-sidebar-form", "column");
  sidebar.dataset.workspaceResizable = "true";
  sidebar.dataset.workspaceCollapsible = options.collapsible ? "true" : "false";
  if (options.hideable) sidebar.dataset.workspaceHideable = "true";
  setRect(sidebar, { height: 700, width: options.sidebarWidth ?? 176 });
  root.append(sidebar);

  const handle = document.createElement("button");
  handle.dataset.appWorkspaceResize = "sidebar";
  handle.dataset.workspaceResizeEdge = "end";
  handle.dataset.workspaceMinSize = "176";
  sidebar.append(handle);
  document.body.append(root);

  return { handle, root, sidebar };
};

const dispatchKey = (element: Element, key: string) => {
  element.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key }) as unknown as Event);
};

beforeEach(() => {
  window = new HappyWindow({ url: "https://ui.test/" });
  frames = new Map();
  frameId = 0;
  resizeObservers = [];
  for (const key of globalKeys) previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.assign(globalThis, {
    window,
    document: window.document,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    PointerEvent: window.PointerEvent,
    MouseEvent: window.MouseEvent,
    TouchEvent: window.TouchEvent,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    KeyboardEvent: window.KeyboardEvent,
    FocusEvent: window.FocusEvent,
    MutationObserver: window.MutationObserver,
    ResizeObserver: TestResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: (callback: Frame) => {
      const id = ++frameId;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
});

afterEach(() => {
  window.close();
  for (const key of globalKeys) {
    const descriptor = previousGlobals.get(key);
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  previousGlobals.clear();
});

describe("AppWorkspace resize controller behaviour", () => {
  test("saving another workspace never sizes a workspace that disables resizing", () => {
    const locked = workspace({ resizable: false });
    const enabled = workspace();
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    setRect(main, { width: 1000, height: 700 });
    const pane = document.createElement("section");
    pane.id = "locked-pane";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceResizable = "true";
    setRect(pane, { width: 300, height: 700 });
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "pane";
    handle.dataset.workspacePanelId = "list";
    handle.setAttribute("aria-controls", pane.id);
    main.append(pane, handle);
    locked.root.append(main);
    const variable = "--k2b-workspace-pane-list-width";
    locked.root.style.setProperty(variable, "300px");
    const dispose = installAppWorkspaceController({ readState: () => ({ version: 2, paneWidths: { list: 440 } }) });
    try {
      flushFrames();
      expect(locked.root.style.getPropertyValue(variable)).toBe("300px");
      dispatchKey(enabled.handle, "ArrowRight");
      expect(enabled.root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("184px");
      expect(locked.root.style.getPropertyValue(variable)).toBe("300px");
    } finally {
      dispose();
    }
  });

  test("Main's share resolves against the root border box for interactive sidebar limits", () => {
    const { root, handle } = workspace({ width: 1462 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceMainMin = "share:0.25,428,772,892";
    root.append(main);
    handle.dataset.workspaceMaxSize = "960";
    const dispose = installAppWorkspaceController({ root });
    try {
      dispatchKey(handle, "End");
      expect(handle.getAttribute("aria-valuemax")).toBe("668"); // floor(1462 - 793.5)
      expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("668px");
      setRect(root, { width: 1536, height: 700 });
      dispatchKey(handle, "End");
      expect(handle.getAttribute("aria-valuemax")).toBe("724"); // 1536 - 812
    } finally {
      dispose();
    }
  });

  for (const levels of [false, true]) {
    test(`a share default stays CSS-owned on attach, resize and reset (levels ${levels})`, () => {
      const { root } = workspace({ width: 1462 });
      const main = document.createElement("main");
      main.className = "k2b-app-workspace__main";
      if (levels) main.dataset.workspaceLevels = "";
      setRect(main, { width: 1100, height: 700 });
      const pane = document.createElement("section");
      pane.id = "share-list";
      pane.className = "k2b-app-workspace__main-pane";
      pane.dataset.workspaceResizable = "true";
      if (levels) {
        pane.dataset.workspaceLevel = "1";
        pane.dataset.workspaceLevelLast = "";
      }
      const variable = "--k2b-workspace-pane-list-width";
      let cssWidth = 353.5;
      // Emulate CSS resolving the share and its pane fit, which Happy DOM cannot evaluate.
      setDynamicRect(pane, () => ({ width: Number.parseFloat(root.style.getPropertyValue(variable)) || cssWidth, height: 700 }));
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = "list";
      handle.dataset.workspaceResizeEdge = "end";
      handle.dataset.workspaceDefaultSize = "share:0.25,-12,332,452";
      handle.setAttribute("aria-controls", pane.id);
      main.append(pane, handle);
      root.append(main);
      const dispose = installAppWorkspaceController({ root });
      try {
        flushFrames();
        expect(root.style.getPropertyValue(variable)).toBe("");
        expect(handle.getAttribute("aria-valuenow")).toBe("354");
        dispatchKey(handle, "ArrowRight");
        expect(root.style.getPropertyValue(variable)).toBe("362px");
        handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        expect(root.style.getPropertyValue(variable)).toBe("");
        expect(handle.getAttribute("aria-valuenow")).toBe("354");
        cssWidth = 372;
        setRect(root, { width: 1536, height: 700 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(root.style.getPropertyValue(variable)).toBe("");
        expect(handle.getAttribute("aria-valuenow")).toBe("372");
        // A subpixel difference at CSS's Main clamp must not store a pixel width.
        setRect(main, { width: cssWidth + APP_WORKSPACE_MAIN_MIN - 0.25, height: 700 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(root.style.getPropertyValue(variable)).toBe("");
      } finally {
        dispose();
      }
    });
  }

  test("share defaults that crowd Main's primary region together are fitted like stored widths", () => {
    const { root } = workspace({ width: 1462 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    setRect(main, { width: 1000, height: 700 });
    const handles = ["left", "right"].map((id) => {
      const pane = document.createElement("section");
      pane.id = `share-${id}`;
      pane.className = "k2b-app-workspace__main-pane";
      pane.dataset.workspaceResizable = "true";
      const variable = `--k2b-workspace-pane-${id}-width`;
      // CSS clamps each share default only against Main: 400 px each would leave the primary region 200 px.
      setDynamicRect(pane, () => ({ width: Number.parseFloat(root.style.getPropertyValue(variable)) || 400, height: 700 }));
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceResizeEdge = "end";
      handle.dataset.workspaceDefaultSize = "share:0.3,-40,240,400";
      handle.dataset.workspaceMinSize = "240";
      handle.setAttribute("aria-controls", pane.id);
      main.append(pane, handle);
      return { variable };
    });
    root.append(main);
    const dispose = installAppWorkspaceController({ root });
    try {
      flushFrames();
      const widths = handles.map(({ variable }) => Number.parseFloat(root.style.getPropertyValue(variable)));
      expect(widths.every((width) => width >= 240)).toBe(true);
      expect(widths[0]! + widths[1]!).toBeLessThanOrEqual(1000 - 320);
    } finally {
      dispose();
    }
  });

  test("a share default crowding Main with non-resizable siblings is fitted like a stored width", () => {
    const { root } = workspace({ width: 1000 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    setRect(main, { width: 1000, height: 700 });
    const fixedPanes = [200, 200].map((width) => {
      const pane = document.createElement("section");
      pane.className = "k2b-app-workspace__main-pane";
      pane.dataset.workspaceResizable = "false";
      setRect(pane, { width, height: 700 });
      main.append(pane);
      return pane;
    });
    const pane = document.createElement("section");
    pane.id = "share-list";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceResizable = "true";
    const variable = "--k2b-workspace-pane-list-width";
    setDynamicRect(pane, () => ({ width: Number.parseFloat(root.style.getPropertyValue(variable)) || 400, height: 700 }));
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "pane";
    handle.dataset.workspacePanelId = "list";
    handle.dataset.workspaceResizeEdge = "end";
    handle.dataset.workspaceDefaultSize = "share:0.4,0,240,400";
    handle.dataset.workspaceMinSize = "240";
    handle.setAttribute("aria-controls", pane.id);
    main.append(pane, handle);
    root.append(main);
    const primaryWidth = () =>
      main.getBoundingClientRect().width -
      fixedPanes.reduce((total, fixed) => total + fixed.getBoundingClientRect().width, 0) -
      pane.getBoundingClientRect().width;
    expect(primaryWidth()).toBeLessThan(APP_WORKSPACE_MAIN_MIN);
    const dispose = installAppWorkspaceController({ root });
    try {
      flushFrames();
      expect(root.style.getPropertyValue(variable)).toBe("280px");
      expect(primaryWidth()).toBe(APP_WORKSPACE_MAIN_MIN);
      expect(handle.getAttribute("aria-valuenow")).toBe("280");
      expect(handle.getAttribute("aria-valuemax")).toBe("280");
    } finally {
      dispose();
    }
  });

  test("restoring a sidebar width preserves the server overlay despite Main's configured minimum", () => {
    const { root, handle } = workspace({ width: 1064, sidebarWidth: 360 });
    root.style.setProperty("--k2b-workspace-main-min", "760px");
    const dispose = installAppWorkspaceController({ root, readState: () => ({ version: 2, sidebarWidth: 360 }) });
    try {
      flushFrames();
      expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("360px");
      expect(handle.getAttribute("aria-valuemax")).toBe("304");
      flushFrames();
      expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("360px");
      dispatchKey(handle, "ArrowLeft");
      expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("304px");
    } finally {
      dispose();
    }
  });

  test("Detail resizing reserves Main's configured minimum", () => {
    const { root, handle } = detailWorkspace();
    root.style.setProperty("--k2b-workspace-main-min", "760px");
    const dispose = installAppWorkspaceController({ root });
    try {
      dispatchKey(handle, "End");
      // 1400 px from Content's start to the workspace's end, less the 8 px inset and Main's 760 px.
      expect(handle.getAttribute("aria-valuemax")).toBe("632");
    } finally {
      dispose();
    }
  });

  test("sidebar resizing reserves Main's configured minimum and never sets max below min", () => {
    const { root, handle, sidebar } = workspace({ width: 1000.75, sidebarWidth: 208 });
    root.style.setProperty("--k2b-workspace-main-min", "760px");
    setDynamicRect(sidebar, () => ({
      width: Number.parseFloat(root.style.getPropertyValue("--k2b-workspace-sidebar-width")) || 208,
      height: 700,
    }));
    const dispose = installAppWorkspaceController({ root });
    try {
      for (let i = 0; i < 30; i++) dispatchKey(handle, "ArrowRight");
      expect(handle.getAttribute("aria-valuemax")).toBe("240");
      expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("240px");
      root.style.setProperty("--k2b-workspace-main-min", "980px");
      dispatchKey(handle, "ArrowRight");
      expect(handle.getAttribute("aria-valuemax")).toBe(handle.getAttribute("aria-valuemin"));
    } finally {
      dispose();
    }
  });

  test("collapses from the sidebar minimum and restores the remembered width", () => {
    const { handle, root, sidebar } = workspace({ collapsible: true });
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, sidebarWidth: 248, sidebarCollapsed: false }),
      writeState: (state) => written.push(state),
    });

    dispatchKey(handle, "ArrowLeft");
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe(`${APP_WORKSPACE_SIDEBAR_COLLAPSED}px`);
    expect(root.dataset.sidebarCollapsed).toBe("true");
    expect(written.at(-1)).toMatchObject({ sidebarWidth: 248, sidebarCollapsed: true });

    setRect(sidebar, { height: 700, width: APP_WORKSPACE_SIDEBAR_COLLAPSED });
    dispatchKey(handle, "ArrowRight");
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("248px");
    expect(root.dataset.sidebarCollapsed).toBeUndefined();
    expect(written.at(-1)).toMatchObject({ sidebarWidth: 248, sidebarCollapsed: false });
    dispose();
  });

  test("applies vertical arrow steps relative to the drawer handle edge", () => {
    const { root } = workspace({ height: 900 });
    const panel = document.createElement("section");
    panel.id = "activity";
    panel.dataset.workspaceResizable = "true";
    setRect(panel, { height: 320, width: 1000 });
    root.append(panel);
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "drawer";
    handle.dataset.workspacePanelId = "activity";
    handle.dataset.workspaceResizeEdge = "end";
    handle.setAttribute("aria-controls", panel.id);
    root.append(handle);
    const dispose = installAppWorkspaceController({ root });

    dispatchKey(handle, "ArrowUp");
    expect(root.style.getPropertyValue("--k2b-workspace-drawer-activity-height")).toBe("312px");

    handle.dataset.workspaceResizeEdge = "start";
    dispatchKey(handle, "ArrowUp");
    expect(root.style.getPropertyValue("--k2b-workspace-drawer-activity-height")).toBe("328px");
    dispose();
  });

  test("resizes a detail panel from its leading edge", () => {
    const { root } = workspace();
    const panel = document.createElement("aside");
    panel.id = "record";
    panel.className = "k2b-app-workspace__detail";
    panel.dataset.workspaceResizable = "true";
    setRect(panel, { height: 700, width: 416 });
    root.append(panel);
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "detail";
    handle.dataset.workspacePanelId = "record";
    handle.dataset.workspaceResizeEdge = "start";
    handle.setAttribute("aria-controls", panel.id);
    root.insertBefore(handle, panel);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({ root, writeState: (state) => written.push(state) });

    dispatchKey(handle, "ArrowLeft");
    expect(root.style.getPropertyValue("--k2b-workspace-detail-record-width")).toBe("424px");
    expect(written.at(-1)).toMatchObject({ detailWidths: { record: 424 } });
    dispose();
  });

  test("tracks the latest live sidebar pointer once per animation frame before applying its snap", () => {
    const { handle, root } = workspace({ collapsible: true });
    const dispose = installAppWorkspaceController({ root });

    handle.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 176,
        pointerId: 7,
      }) as unknown as Event,
    );
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 206, pointerId: 7 }));
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 218, pointerId: 7 }));
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("");
    flushFrames();

    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("218px");
    expect(root.dataset.workspaceResizeActive).toBe("sidebar");
    dispose();
  });

  test("flushes the latest live resize before disposal", () => {
    const { handle, root } = workspace();
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({ root, writeState: (state) => written.push(state) });

    handle.dispatchEvent(
      new window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 176, pointerId: 7 }) as unknown as Event,
    );
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 218, pointerId: 7 }));
    dispose();

    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("218px");
    expect(written.at(-1)).toMatchObject({ sidebarWidth: 218 });
  });

  test("keeps a live pane preference through multi-pane reconciliation", async () => {
    const { root } = workspace({ width: 1400 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    let mainWidth = 1200;
    setDynamicRect(main, () => ({ height: 700, width: mainWidth }));

    const pane = document.createElement("section");
    pane.id = "conversation-list";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceResizable = "true";
    const paneVariable = "--k2b-workspace-pane-conversations-width";
    setDynamicRect(pane, () => ({
      height: 700,
      width: Number.parseFloat(root.style.getPropertyValue(paneVariable)) || 430,
    }));
    const paneHandle = document.createElement("button");
    paneHandle.dataset.appWorkspaceResize = "pane";
    paneHandle.dataset.workspacePanelId = "conversations";
    paneHandle.dataset.workspaceResizeEdge = "end";
    paneHandle.dataset.workspaceDefaultSize = "430";
    paneHandle.dataset.workspaceMinSize = "300";
    paneHandle.dataset.workspaceMaxSize = "620";
    paneHandle.setAttribute("aria-controls", pane.id);
    const secondPane = document.createElement("section");
    secondPane.id = "activity-list";
    secondPane.className = "k2b-app-workspace__main-pane";
    secondPane.dataset.workspaceResizable = "true";
    const secondVariable = "--k2b-workspace-pane-activity-width";
    setDynamicRect(secondPane, () => ({
      height: 700,
      width: Number.parseFloat(root.style.getPropertyValue(secondVariable)) || 400,
    }));
    const secondHandle = document.createElement("button");
    secondHandle.dataset.appWorkspaceResize = "pane";
    secondHandle.dataset.workspacePanelId = "activity";
    secondHandle.dataset.workspaceDefaultSize = "400";
    secondHandle.dataset.workspaceMinSize = "300";
    secondHandle.dataset.workspaceMaxSize = "620";
    secondHandle.setAttribute("aria-controls", secondPane.id);
    const primary = document.createElement("section");
    primary.className = "k2b-app-workspace__main-primary";
    main.append(pane, paneHandle, primary, secondHandle, secondPane);
    root.append(main);

    const detail = document.createElement("aside");
    detail.className = "k2b-app-workspace__detail";
    detail.hidden = true;
    root.append(detail);

    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { conversations: 430, activity: 400 } }),
      writeState: (state) => written.push(state),
    });
    flushFrames();

    paneHandle.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 430,
        pointerId: 7,
      }) as unknown as Event,
    );
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 480, pointerId: 7 }));
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("480px");

    mainWidth = 1000;
    detail.hidden = false;
    await Promise.resolve();
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("351px");
    expect(root.style.getPropertyValue(secondVariable)).toBe("329px");

    resizeObservers.forEach((observer) => observer.trigger());
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("351px");

    window.dispatchEvent(new window.PointerEvent("pointerup", { clientX: 480, pointerId: 7 }));
    expect(root.style.getPropertyValue(paneVariable)).toBe("351px");
    expect(written).toEqual([expect.objectContaining({ paneWidths: { conversations: 480, activity: 400 } })]);

    resizeObservers.forEach((observer) => observer.trigger());
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("351px");

    paneHandle.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 351,
        pointerId: 8,
      }) as unknown as Event,
    );
    resizeObservers.forEach((observer) => observer.trigger());
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("351px");
    window.dispatchEvent(new window.PointerEvent("pointerup", { clientX: 351, pointerId: 8 }));
    expect(root.style.getPropertyValue(paneVariable)).toBe("351px");
    expect(written).toHaveLength(1);
    dispose();
  });

  test("hides a hideable sidebar dragged below half its minimum without persisting the drag", () => {
    const { handle, root, sidebar } = workspace({ hideable: true, sidebarWidth: 240 });
    const written: unknown[] = [];
    // What the layout looks like when the host receives the request.
    const requests: { preview: string | undefined; width: string }[] = [];
    sidebar.addEventListener(APP_WORKSPACE_SIDEBAR_HIDE_EVENT, () =>
      requests.push({
        preview: sidebar.dataset.workspaceHidePreview,
        width: root.style.getPropertyValue("--k2b-workspace-sidebar-width"),
      }),
    );
    const dispose = installAppWorkspaceController({ root, writeState: (state) => written.push(state) });
    flushFrames();
    const drag = (clientX: number) => {
      window.dispatchEvent(new window.PointerEvent("pointermove", { clientX, pointerId: 7 }));
      flushFrames();
    };

    handle.dispatchEvent(
      new window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 240, pointerId: 7 }) as unknown as Event,
    );
    // Between the minimum and half of it the sidebar stays at its minimum.
    drag(100);
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("176px");
    expect(sidebar.dataset.workspaceHidePreview).toBeUndefined();
    drag(80);
    expect(sidebar.dataset.workspaceHidePreview).toBe("true");
    // The preview keeps the minimum width, so the work area does not change during the drag.
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("176px");
    // Dragging back out cancels the preview.
    drag(200);
    expect(sidebar.dataset.workspaceHidePreview).toBeUndefined();
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("200px");
    drag(20);
    expect(sidebar.dataset.workspaceHidePreview).toBe("true");

    window.dispatchEvent(new window.PointerEvent("pointerup", { clientX: 20, pointerId: 7 }));
    // The request arrives in the layout the user saw at release, before the width is restored.
    expect(requests).toEqual([{ preview: "true", width: "200px" }]);
    expect(sidebar.dataset.workspaceHidePreview).toBeUndefined();
    // The width before the drag is what showing the sidebar again restores.
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("240px");
    expect(written).toEqual([]);
    dispose();
  });

  test("never hides a sidebar without the hideable marker", () => {
    const { handle, root, sidebar } = workspace({ sidebarWidth: 240 });
    const requests: Event[] = [];
    sidebar.addEventListener(APP_WORKSPACE_SIDEBAR_HIDE_EVENT, (event) => requests.push(event));
    const dispose = installAppWorkspaceController({ root });

    handle.dispatchEvent(
      new window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 240, pointerId: 7 }) as unknown as Event,
    );
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 10, pointerId: 7 }));
    flushFrames();
    expect(sidebar.dataset.workspaceHidePreview).toBeUndefined();
    window.dispatchEvent(new window.PointerEvent("pointerup", { clientX: 10, pointerId: 7 }));
    expect(requests).toEqual([]);
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("176px");
    dispose();
  });

  test("settles pointer cancellation and window blur exactly once", () => {
    const { handle, root } = workspace({ sidebarWidth: 220 });
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({ root, writeState: (state) => written.push(state) });
    flushFrames();

    handle.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 220,
        pointerId: 7,
      }) as unknown as Event,
    );
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 240, pointerId: 7 }));
    resizeObservers.forEach((observer) => observer.trigger());
    flushFrames();
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("240px");

    window.dispatchEvent(new window.PointerEvent("pointercancel", { pointerId: 7 }));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ sidebarWidth: 240, sidebarCollapsed: false });
    expect(root.dataset.workspaceResizeActive).toBeUndefined();
    expect(handle.dataset.workspaceResizeActive).toBeUndefined();

    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 260, pointerId: 7 }));
    window.dispatchEvent(new window.PointerEvent("pointerup", { pointerId: 7 }));
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("240px");
    expect(written).toHaveLength(1);

    handle.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 220,
        pointerId: 8,
      }) as unknown as Event,
    );
    window.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 250, pointerId: 8 }));
    window.dispatchEvent(new window.Event("blur"));
    expect(written).toHaveLength(2);
    expect(written[1]).toMatchObject({ sidebarWidth: 250, sidebarCollapsed: false });

    window.dispatchEvent(new window.PointerEvent("pointerup", { pointerId: 8 }));
    expect(written).toHaveLength(2);
    dispose();
  });

  test("does not reconcile a hidden, zero-width or locked workspace", () => {
    for (const mode of ["hidden", "zero", "locked"] as const) {
      const { root } = workspace({
        resizable: mode !== "locked",
        width: mode === "zero" ? 0 : 1000,
      });
      if (mode === "hidden") root.style.display = "none";
      const dispose = installAppWorkspaceController({
        root,
        readState: () => ({ version: 2, sidebarWidth: 248 }),
      });
      flushFrames();
      expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width"), mode).toBe("");
      dispose();
      root.remove();
    }
  });

  test("refits panes when detail visibility changes without overwriting their preferred width", async () => {
    let rootWidth = 1300;
    const { root } = workspace({ sidebarWidth: 208 });
    setDynamicRect(root, () => ({ height: 700, width: rootWidth }));

    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    const primary = document.createElement("section");
    primary.className = "k2b-app-workspace__main-primary";
    main.append(primary);

    const pane = document.createElement("section");
    pane.id = "main-two";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceResizable = "true";
    const paneVariable = "--k2b-workspace-pane-main-2-width";
    setDynamicRect(pane, () => ({
      height: 700,
      width: Number.parseFloat(root.style.getPropertyValue(paneVariable)) || 640,
    }));
    const paneHandle = document.createElement("button");
    paneHandle.dataset.appWorkspaceResize = "pane";
    paneHandle.dataset.workspacePanelId = "main-2";
    paneHandle.dataset.workspaceDefaultSize = "640";
    paneHandle.dataset.workspaceMinSize = "240";
    paneHandle.dataset.workspaceMaxSize = "640";
    paneHandle.setAttribute("aria-controls", pane.id);
    main.append(paneHandle, pane);
    root.append(main);

    const detail = document.createElement("aside");
    detail.id = "record";
    detail.className = "k2b-app-workspace__detail";
    detail.dataset.workspaceResizable = "true";
    detail.hidden = true;
    setRect(detail, { height: 700, width: 320 });
    const detailHandle = document.createElement("button");
    detailHandle.dataset.appWorkspaceResize = "detail";
    detailHandle.dataset.workspacePanelId = "record";
    detailHandle.dataset.workspaceDefaultSize = "320";
    detailHandle.dataset.workspaceMinSize = "320";
    detailHandle.dataset.workspaceMaxSize = "640";
    detailHandle.setAttribute("aria-controls", detail.id);
    root.append(detailHandle, detail);
    setDynamicRect(main, () => ({
      height: 700,
      width: rootWidth - 208 - (detail.hidden ? 0 : 320 + 16),
    }));

    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { "main-2": 640 } }),
      writeState: (state) => written.push(state),
    });
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("640px");

    detail.hidden = false;
    await Promise.resolve();
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("436px");
    expect(written).toEqual([]);

    detail.hidden = true;
    await Promise.resolve();
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("640px");

    rootWidth = 1100;
    resizeObservers.forEach((observer) => observer.trigger());
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("572px");

    rootWidth = 1300;
    resizeObservers.forEach((observer) => observer.trigger());
    flushFrames();
    expect(root.style.getPropertyValue(paneVariable)).toBe("640px");
    dispose();
  });

  test("shrinks multiple auxiliary panes fairly around the flexible main anchor", () => {
    const { root } = workspace({ sidebarWidth: 208, width: 1208 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    setRect(main, { height: 700, width: 1000 });
    const primary = document.createElement("section");
    primary.className = "k2b-app-workspace__main-primary";
    main.append(primary);

    for (const id of ["two", "three"]) {
      const pane = document.createElement("section");
      pane.id = `main-${id}`;
      pane.className = "k2b-app-workspace__main-pane";
      pane.dataset.workspaceResizable = "true";
      const variable = `--k2b-workspace-pane-${id}-width`;
      setDynamicRect(pane, () => ({
        height: 700,
        width: Number.parseFloat(root.style.getPropertyValue(variable)) || 500,
      }));
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceDefaultSize = "500";
      handle.dataset.workspaceMinSize = "240";
      handle.dataset.workspaceMaxSize = "640";
      handle.setAttribute("aria-controls", pane.id);
      main.append(handle, pane);
    }
    root.append(main);

    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { two: 500, three: 500 } }),
    });
    flushFrames();

    expect(root.style.getPropertyValue("--k2b-workspace-pane-two-width")).toBe("340px");
    expect(root.style.getPropertyValue("--k2b-workspace-pane-three-width")).toBe("340px");
    dispose();
  });

  test("refreshes handle values on focus and removes listeners on dispose", () => {
    const { handle, root } = workspace({ sidebarWidth: 220 });
    const dispose = installAppWorkspaceController({ root });

    handle.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }) as unknown as Event);
    expect(handle.getAttribute("aria-valuenow")).toBe("220");
    dispose();

    dispatchKey(handle, "ArrowRight");
    expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("");
  });
});

const detailWorkspace = (
  options: {
    open?: boolean;
    closable?: boolean;
    steppable?: boolean;
    documentRoot?: boolean;
    onStep?: (direction: 1 | -1) => HTMLElement | void;
  } = {},
) => {
  const { root, sidebar } = workspace({ width: 1400 });
  const content = document.createElement("div");
  content.className = "k2b-app-workspace__content";
  setRect(content, { width: 1200, height: 700 });
  const main = document.createElement("main");
  main.className = "k2b-app-workspace__main";
  const item = document.createElement("button");
  item.textContent = "Selected row";
  item.scrollIntoView = () => {};
  main.append(item);
  const aside = document.createElement("aside");
  aside.id = "detail-record";
  aside.className = "k2b-app-workspace__detail";
  aside.hidden = options.open === false;
  aside.dataset.workspaceResizable = "true";
  if (options.closable !== false) aside.dataset.workspaceDetailClosable = "true";
  if (options.steppable) aside.dataset.workspaceDetailSteppable = "true";
  const title = document.createElement("h2");
  title.textContent = "Record";
  const close = document.createElement("button");
  close.textContent = "Close";
  aside.append(title, close);
  setRect(aside, { width: 416, height: 684 });
  const handle = document.createElement("button");
  handle.dataset.appWorkspaceResize = "detail";
  handle.dataset.workspacePanelId = "record";
  handle.dataset.workspaceDefaultSize = "416";
  handle.setAttribute("aria-controls", aside.id);
  content.append(main, handle, aside);
  root.append(content);
  const closed: Event[] = [];
  const steps: number[] = [];
  aside.addEventListener(APP_WORKSPACE_DETAIL_CLOSE_EVENT, (event) => closed.push(event));
  aside.addEventListener(APP_WORKSPACE_DETAIL_STEP_EVENT, (event) => {
    if (event instanceof CustomEvent) {
      steps.push(event.detail.direction);
      const item = options.onStep?.(event.detail.direction);
      if (item instanceof HTMLElement) event.detail.item = item;
    }
  });
  return { root, content, main, item, aside, title, close, handle, sidebar, closed, steps };
};
const detailKey = (target: Element, key: string, prevented = false) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  if (prevented) event.preventDefault();
  target.dispatchEvent(event);
  return event;
};
const rememberPointer = (item: HTMLElement) => item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
const detailTouch = (target: HTMLElement, type: string, x: number, y: number) => {
  const event = new TouchEvent(type, { bubbles: true, cancelable: true });
  // happy-dom supplies TouchEvent but not Touch; only these coordinates are consumed.
  Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [{ identifier: 1, clientX: x, clientY: y }] });
  target.dispatchEvent(event);
  return event;
};

describe("phone page workspace isolation", () => {
  const viewport = (matches = true) => {
    const changes = new window.EventTarget();
    const phone = {
      matches,
      addEventListener: changes.addEventListener.bind(changes),
      removeEventListener: changes.removeEventListener.bind(changes),
    };
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) =>
        query === "(max-width: 63.999rem)" ? phone : { matches: false, addEventListener() {}, removeEventListener() {} },
    });
    return (matches: boolean) => {
      phone.matches = matches;
      changes.dispatchEvent(new window.Event("change"));
    };
  };

  test("Tab leaves visible host surfaces above a phone page operable and redirects only covered focus or body", () => {
    viewport();
    const { root, aside, close } = detailWorkspace();
    aside.dataset.workspaceDetailPhone = "page";
    const hostControl = document.createElement("button");
    const icon = document.createElement("span");
    hostControl.append(icon);
    document.body.append(hostControl);
    setRect(hostControl, { width: 80, height: 40 });
    let hit: Element | null = hostControl;
    const points: number[][] = [];
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: (x: number, y: number) => {
        points.push([x, y]);
        return hit;
      },
    });
    const dispose = installAppWorkspaceController({ root });
    try {
      for (const visibleHit of [hostControl, icon]) {
        hit = visibleHit;
        hostControl.focus();
        for (const shiftKey of [false, true]) {
          const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
          hostControl.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(false);
          expect(document.activeElement === hostControl).toBe(true);
        }
      }
      expect(points).toEqual([
        [40, 20],
        [40, 20],
        [40, 20],
        [40, 20],
      ]);
      // The same control underneath the page must enter the page instead.
      hit = aside;
      expect(detailKey(hostControl, "Tab").defaultPrevented).toBe(true);
      expect(document.activeElement === close).toBe(true);
      // Body focus after a load still enters the page, regardless of hit-testing.
      hit = document.body;
      close.blur();
      expect(document.activeElement === document.body).toBe(true);
      expect(detailKey(document.body, "Tab").defaultPrevented).toBe(true);
      expect(document.activeElement === close).toBe(true);
    } finally {
      dispose();
    }
  });

  test("isolates only the workspace path, preserves application inert, and restores focus on close", async () => {
    viewport();
    const { root, content, main, aside, sidebar, item, close, handle } = detailWorkspace({ open: false });
    aside.dataset.workspaceDetailPhone = "page";
    sidebar.setAttribute("inert", "");
    const head = document.createElement("header");
    root.prepend(head);
    const island = document.createElement("solid-island");
    const client = document.createElement("solid-client");
    const sibling = document.createElement("button");
    const innerSibling = document.createElement("button");
    content.append(island);
    island.append(sibling, client);
    client.append(innerSibling, aside);
    const outside = document.createElement("button");
    document.body.append(outside);
    const dispose = installAppWorkspaceController({ root });
    try {
      item.focus();
      rememberPointer(item);
      aside.hidden = false;
      await window.happyDOM.whenAsyncComplete();
      const touched = [main, handle, head, sibling, innerSibling];
      for (const region of touched) expect(region.hasAttribute("inert")).toBe(true);
      for (const region of [root, content, island, client, aside, outside]) expect(region.hasAttribute("inert")).toBe(false);
      // Repeated observer runs must not forget which attributes belong to the controller.
      aside.append(document.createElement("span"));
      await window.happyDOM.whenAsyncComplete();
      close.focus();
      aside.addEventListener(APP_WORKSPACE_DETAIL_CLOSE_EVENT, () => {
        aside.hidden = true;
      });
      detailKey(close, "Escape");
      await window.happyDOM.whenAsyncComplete();
      for (const region of touched) expect(region.hasAttribute("inert")).toBe(false);
      expect(sidebar.hasAttribute("inert")).toBe(true);
      expect(document.activeElement === item).toBe(true);
    } finally {
      dispose();
    }
  });

  test("leaves sheets and desktop alone, then releases phone isolation on resize, removal, and disposal", async () => {
    const setPhone = viewport(false);
    const { root, main, aside, sidebar } = detailWorkspace();
    aside.dataset.workspaceDetailPhone = "page";
    const dispose = installAppWorkspaceController({ root: document });
    try {
      expect(root.querySelector("[inert]")).toBeNull();
      setPhone(true);
      expect(main.hasAttribute("inert")).toBe(true);
      setPhone(false);
      expect(root.querySelector("[inert]")).toBeNull();
      delete aside.dataset.workspaceDetailPhone;
      setPhone(true);
      expect(root.querySelector("[inert]")).toBeNull();
      aside.dataset.workspaceDetailPhone = "page";
      setPhone(true);
      const added = document.createElement("button");
      main.parentElement!.append(added);
      await window.happyDOM.whenAsyncComplete();
      expect(added.hasAttribute("inert")).toBe(true);
      aside.remove();
      await window.happyDOM.whenAsyncComplete();
      expect(root.querySelector("[inert]")).toBeNull();
      main.parentElement!.append(aside);
      await window.happyDOM.whenAsyncComplete();
      expect(sidebar.hasAttribute("inert")).toBe(true);
      root.remove();
      await window.happyDOM.whenAsyncComplete();
      expect(root.querySelector("[inert]")).toBeNull();
      document.body.append(root);
      await window.happyDOM.whenAsyncComplete();
      expect(main.hasAttribute("inert")).toBe(true);
    } finally {
      dispose();
    }
    expect(root.querySelector("[inert]")).toBeNull();
    setPhone(false);
    setPhone(true);
    expect(root.querySelector("[inert]")).toBeNull();
  });
});

describe("floating detail controller", () => {
  test("enables motion after two frames, including inserted roots, and cancels it on disposal", async () => {
    const { root } = detailWorkspace();
    const dispose = installAppWorkspaceController({ root: document });
    expect(root.hasAttribute("data-workspace-motion")).toBe(false);
    flushFrames();
    expect(root.hasAttribute("data-workspace-motion")).toBe(false);
    flushFrames();
    expect(root.hasAttribute("data-workspace-motion")).toBe(true);
    const inserted = detailWorkspace().root;
    await window.happyDOM.whenAsyncComplete();
    flushFrames();
    expect(inserted.hasAttribute("data-workspace-motion")).toBe(false);
    flushFrames();
    expect(inserted.hasAttribute("data-workspace-motion")).toBe(true);
    dispose();
    expect(root.hasAttribute("data-workspace-motion")).toBe(false);
    expect(inserted.hasAttribute("data-workspace-motion")).toBe(false);
    expect(frames.size).toBe(0);
  });

  test("Escape requests close only when the owning detail is closable", () => {
    const first = detailWorkspace();
    const second = detailWorkspace({ closable: false });
    const dispose = installAppWorkspaceController({ root: document });
    expect(detailKey(first.item, "Escape").defaultPrevented).toBe(true);
    expect(detailKey(second.close, "Escape").defaultPrevented).toBe(false);
    expect(first.closed).toHaveLength(1);
    expect(second.closed).toHaveLength(0);
    detailKey(document.body, "Escape");
    expect(first.closed).toHaveLength(1);
    dispose();
  });

  test("document application handlers registered later can consume detail keys", () => {
    const { root, item, closed, steps } = detailWorkspace({ steppable: true });
    const dispose = installAppWorkspaceController({ root });
    const consume = (event: KeyboardEvent) => event.preventDefault();
    document.addEventListener("keydown", consume);
    for (const key of ["Escape", "j", "k", "F6"]) detailKey(item, key);
    expect(closed).toHaveLength(0);
    expect(steps).toHaveLength(0);
    document.removeEventListener("keydown", consume);
    let applicationKeys = 0;
    const observe = () => applicationKeys++;
    document.addEventListener("keydown", observe);
    detailKey(item, "Escape");
    expect(applicationKeys).toBe(1);
    expect(closed).toHaveLength(1);
    dispose();
    detailKey(item, "Escape");
    expect(closed).toHaveLength(1);
    document.removeEventListener("keydown", observe);
  });

  test("Escape clicks a declarative close button without an onClose contract", () => {
    const { root, aside, close, closed } = detailWorkspace({ closable: false });
    close.dataset.workspaceDetailClose = "";
    let clicks = 0;
    close.addEventListener("click", () => clicks++);
    const dispose = installAppWorkspaceController({ root });
    expect(detailKey(aside, "Escape").defaultPrevented).toBe(true);
    expect(clicks).toBe(1);
    expect(closed).toHaveLength(0);
    dispose();
  });

  test("a nested detail's declarative control does not make the outer panel closable", () => {
    const outer = detailWorkspace({ closable: false });
    const inner = detailWorkspace({ closable: false });
    inner.close.dataset.workspaceDetailClose = "";
    let clicks = 0;
    inner.close.addEventListener("click", () => clicks++);
    outer.aside.append(inner.root);
    const dispose = installAppWorkspaceController({ root: outer.root });
    expect(detailKey(outer.item, "Escape").defaultPrevented).toBe(false);
    expect(clicks).toBe(0);
    expect(outer.closed).toHaveLength(0);
    dispose();
  });

  test("ignores typing, menus, dialogs, expanded controls, modifiers, and prevented keys", () => {
    const { root, aside, item, closed } = detailWorkspace();
    const dispose = installAppWorkspaceController({ root });
    const input = document.createElement("input");
    aside.append(input);
    detailKey(input, "Escape");
    detailKey(item, "Escape", true);
    for (const role of ["menu", "listbox", "dialog", "textbox", "combobox", "searchbox", "spinbutton"]) {
      const region = document.createElement("div");
      region.setAttribute("role", role);
      region.append(document.createElement("button"));
      aside.append(region);
      detailKey(region.firstElementChild!, "Escape");
      region.remove();
    }
    const dialog = document.createElement("dialog");
    dialog.open = true;
    document.body.append(dialog);
    detailKey(item, "Escape");
    dialog.remove();
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    detailKey(item, "Escape");
    modal.remove();
    item.setAttribute("aria-expanded", "true");
    item.setAttribute("aria-haspopup", "menu");
    detailKey(item, "Escape");
    item.removeAttribute("aria-expanded");
    item.removeAttribute("aria-haspopup");
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", ctrlKey: true, bubbles: true }));
    expect(closed).toHaveLength(0);
    dispose();
  });

  test("an inline preview leaves Escape to the detail while the maximised preview owns it", () => {
    const { root, aside, item, closed } = detailWorkspace();
    const dialog = document.createElement("dialog");
    dialog.open = true;
    aside.append(dialog);
    const dispose = installAppWorkspaceController({ root });
    detailKey(item, "Escape");
    expect(closed).toHaveLength(0);
    dialog.dataset.inline = "";
    expect(detailKey(item, "Escape").defaultPrevented).toBe(true);
    expect(closed).toHaveLength(1);
    dispose();
  });

  test("an expanded tree row without a popup still closes the detail with Escape", () => {
    const { root, item, closed } = detailWorkspace();
    item.setAttribute("role", "treeitem");
    item.setAttribute("aria-expanded", "true");
    const dispose = installAppWorkspaceController({ root });
    expect(detailKey(item, "Escape").defaultPrevented).toBe(true);
    expect(closed).toHaveLength(1);
    dispose();
  });

  test("the overlay sidebar handles Escape before the detail", () => {
    Object.defineProperty(window, "matchMedia", { value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
    const { root, sidebar, closed } = detailWorkspace();
    sidebar.style.setProperty("--k2b-workspace-sidebar-form", "overlay");
    const toggle = document.createElement("button");
    toggle.dataset.appWorkspaceSidebarToggle = "";
    root.prepend(toggle);
    const nav = document.createElement("button");
    sidebar.append(nav);
    const dispose = installAppWorkspaceController({ root });
    toggle.click();
    expect(root.dataset.sidebarOverlay).toBe("open");
    expect(detailKey(sidebar, "Escape").defaultPrevented).toBe(true);
    expect(root.dataset.sidebarOverlay).toBeUndefined();
    expect(closed).toHaveLength(0);
    dispose();
  });

  test("J and K step only a steppable detail and never while typing", () => {
    const { root, item, aside, steps } = detailWorkspace({ steppable: true });
    const dispose = installAppWorkspaceController({ root });
    detailKey(item, "j");
    detailKey(item, "K");
    const input = document.createElement("textarea");
    aside.append(input);
    detailKey(input, "j");
    aside.removeAttribute("data-workspace-detail-steppable");
    detailKey(item, "j");
    expect(steps).toEqual([1, -1]);
    dispose();
  });

  test("a stepped Main item becomes the return target for F6 and Escape", async () => {
    const next = document.createElement("button");
    const { root, main, item, title, aside } = detailWorkspace({ steppable: true, onStep: () => next });
    main.append(next);
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    detailKey(item, "F6");
    detailKey(title, "j");
    detailKey(title, "F6");
    expect(document.activeElement === next).toBe(true);
    detailKey(next, "F6");
    expect(detailKey(title, "Escape").defaultPrevented).toBe(true);
    aside.hidden = true;
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === next).toBe(true);
    dispose();
  });

  for (const focus of ["old item", "elsewhere in Main"]) {
    test(`J from ${focus} focuses the stepped Main item`, () => {
      const next = document.createElement("button");
      const { root, main, item } = detailWorkspace({ steppable: true, onStep: () => next });
      main.append(next);
      const dispose = installAppWorkspaceController({ root });
      item.focus();
      const target = focus === "old item" ? item : main;
      if (target === main) {
        main.tabIndex = -1;
        main.focus();
      }
      expect(detailKey(target, "j").defaultPrevented).toBe(true);
      expect(document.activeElement === next).toBe(true);
      dispose();
    });
  }

  test("J inside the panel waits for the new title and focuses it", async () => {
    const next = document.createElement("button");
    const { root, main, item, close, title } = detailWorkspace({ steppable: true, onStep: () => next });
    main.append(next);
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    close.focus();
    detailKey(close, "j");
    expect(document.activeElement === close).toBe(true);
    title.firstChild!.nodeValue = "Next record";
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === title).toBe(true);
    dispose();
  });

  test("J inside the panel focuses a title the step swapped at once", () => {
    const next = document.createElement("button");
    const fresh = document.createElement("h2");
    fresh.textContent = "Next record";
    const { root, main, item, aside, close, title } = detailWorkspace({
      steppable: true,
      onStep: () => {
        title.remove();
        close.remove();
        aside.append(fresh);
        return next;
      },
    });
    main.append(next);
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    close.focus();
    detailKey(close, "j");
    expect(document.activeElement === fresh).toBe(true);
    dispose();
  });

  for (const second of ["another item", "nothing past the last item"]) {
    test(`a second J from the body, after the first removed the focused title, returns focus to the title for ${second}`, async () => {
      const items = [document.createElement("button"), document.createElement("button")];
      let index = 0;
      const { root, main, item, aside, title } = detailWorkspace({
        steppable: true,
        onStep: () => {
          title.remove();
          if (second === "nothing past the last item" && index === 1) return;
          return items[index++];
        },
      });
      main.append(...items);
      const dispose = installAppWorkspaceController({ root });
      item.focus();
      title.tabIndex = -1;
      title.focus();
      detailKey(title, "j");
      expect(document.activeElement === document.body).toBe(true);
      detailKey(document.body, "j");
      const fresh = document.createElement("h2");
      fresh.textContent = "Third record";
      aside.append(fresh);
      await window.happyDOM.whenAsyncComplete();
      expect(document.activeElement === fresh).toBe(true);
      dispose();
    });
  }

  test("a J from the body leaves focus alone once the person moved on from the panel", async () => {
    const next = document.createElement("button");
    const { root, main, item, aside, title } = detailWorkspace({
      steppable: true,
      onStep: () => {
        title.remove();
        return next;
      },
    });
    main.append(next);
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    title.tabIndex = -1;
    title.focus();
    detailKey(title, "j");
    rememberPointer(next);
    detailKey(document.body, "j");
    const fresh = document.createElement("h2");
    fresh.textContent = "Next record";
    aside.append(fresh);
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === document.body).toBe(true);
    dispose();
  });

  test("a step returning nothing keeps the previous item for F6", () => {
    const { root, item, title } = detailWorkspace({ steppable: true });
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    detailKey(item, "F6");
    detailKey(title, "j");
    detailKey(title, "F6");
    expect(document.activeElement === item).toBe(true);
    dispose();
  });

  test("F6 switches focus between the remembered row and title", () => {
    const { root, item, title } = detailWorkspace();
    const dispose = installAppWorkspaceController({ root });
    rememberPointer(item);
    item.focus();
    expect(detailKey(item, "F6").defaultPrevented).toBe(true);
    expect(document.activeElement === title).toBe(true);
    detailKey(title, "F6");
    expect(document.activeElement === item).toBe(true);
    dispose();
    expect(title.hasAttribute("tabindex")).toBe(false);
  });

  test("a keyboard open focuses the title and closing returns to its row", async () => {
    const { root, item, title, aside } = detailWorkspace({ open: false });
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    detailKey(item, "Enter");
    aside.hidden = false;
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === title).toBe(true);
    aside.hidden = true;
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === item).toBe(true);
    dispose();
  });

  test("a keyboard open waits for an asynchronously rendered title", async () => {
    const { root, item, title, aside } = detailWorkspace({ open: false });
    title.remove();
    const dispose = installAppWorkspaceController({ root });
    item.focus();
    detailKey(item, "Enter");
    aside.hidden = false;
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === item).toBe(true);
    aside.append(title);
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === title).toBe(true);
    dispose();
    expect(title.hasAttribute("tabindex")).toBe(false);
  });

  for (const action of ["focus", "pointer", "key", "hide", "disconnect", "dispose"]) {
    test(`a pending title request yields to ${action}`, async () => {
      const { root, item, close, title, aside } = detailWorkspace({ open: false });
      title.remove();
      const dispose = installAppWorkspaceController({ root });
      item.focus();
      detailKey(item, "Enter");
      aside.hidden = false;
      await window.happyDOM.whenAsyncComplete();
      if (action === "focus") close.focus();
      else if (action === "pointer") rememberPointer(close);
      else if (action === "key") detailKey(item, "ArrowDown");
      else if (action === "hide") aside.hidden = true;
      else if (action === "disconnect") root.remove();
      else dispose();
      await window.happyDOM.whenAsyncComplete();
      if (action === "disconnect") document.body.append(root);
      aside.append(title);
      await window.happyDOM.whenAsyncComplete();
      expect(title.hasAttribute("tabindex")).toBe(false);
      if (action === "focus") expect(document.activeElement === close).toBe(true);
      if (action !== "dispose") dispose();
    });
  }

  for (const change of ["replacement", "text"]) {
    test(`Enter on an open panel focuses a title after ${change}`, async () => {
      const { root, item, title, aside } = detailWorkspace();
      const dispose = installAppWorkspaceController({ root });
      item.focus();
      detailKey(item, "Enter");
      const next = change === "replacement" ? document.createElement("h2") : title;
      if (next === title) title.firstChild!.nodeValue = "Another record";
      else {
        next.textContent = title.textContent;
        title.replaceWith(next);
      }
      await window.happyDOM.whenAsyncComplete();
      expect(document.activeElement === next).toBe(true);
      expect(aside.hidden).toBe(false);
      dispose();
    });
  }

  test("Enter in an editor in Main types and never moves focus to a changed title", async () => {
    const { root, main, title } = detailWorkspace();
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.tabIndex = 0;
    main.append(editor);
    const dispose = installAppWorkspaceController({ root });
    editor.focus();
    detailKey(editor, "Enter");
    title.firstChild!.nodeValue = "Renamed while typing";
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === editor).toBe(true);
    dispose();
  });

  for (const key of ["Enter", " "]) {
    test(`${key === " " ? "Space" : key} on an unchanged open panel ignores unrelated mutations`, async () => {
      const { root, item, aside, title } = detailWorkspace();
      const dispose = installAppWorkspaceController({ root });
      item.focus();
      detailKey(item, key);
      aside.append(document.createElement("span"));
      await window.happyDOM.whenAsyncComplete();
      expect(document.activeElement === item).toBe(true);
      expect(title.hasAttribute("tabindex")).toBe(false);
      dispose();
    });
  }

  test("roving row focus replaces the remembered wrapper for F6 and close", async () => {
    const { root, main, aside, title } = detailWorkspace({ open: false });
    const wrap = document.createElement("div");
    wrap.tabIndex = 0;
    wrap.style.overflowY = "auto";
    const row = document.createElement("div");
    row.tabIndex = -1;
    wrap.append(row);
    main.append(wrap);
    const dispose = installAppWorkspaceController({ root });
    rememberPointer(row);
    row.focus();
    aside.hidden = false;
    await window.happyDOM.whenAsyncComplete();
    detailKey(row, "F6");
    expect(document.activeElement === title).toBe(true);
    detailKey(title, "F6");
    expect(document.activeElement === row).toBe(true);
    title.focus();
    aside.hidden = true;
    await window.happyDOM.whenAsyncComplete();
    expect(document.activeElement === row).toBe(true);
    dispose();
  });

  test("levels ignore hidden handles and keep the shown-last pane flexible", () => {
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({ matches: query === "(min-width: 64rem)", addEventListener() {}, removeEventListener() {} }),
    });
    const { root } = workspace({ width: 1024 });
    const main = document.createElement("div");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    setRect(main, { width: 816, height: 700 });
    const handles: HTMLButtonElement[] = [];
    for (const [index, id] of ["sections", "items", "item"].entries()) {
      const pane = document.createElement("section");
      pane.id = id;
      pane.className = `k2b-app-workspace__main-pane ${index === 2 ? "is-primary" : ""}`;
      pane.dataset.workspaceLevel = String(index + 1);
      pane.dataset.workspaceLevelLast = index === 1 ? "1 2" : index === 2 ? "3" : "";
      pane.dataset.workspaceResizable = index === 2 ? "false" : "true";
      setRect(pane, { width: index === 0 ? 300 : 516, height: 700 });
      if (index === 2) pane.style.display = "none";
      main.append(pane);
      if (index === 2) continue;
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceResizeEdge = "end";
      handle.dataset.workspaceDefaultSize = "320";
      handle.dataset.workspaceMinSize = "200";
      handle.dataset.workspaceMaxSize = "720";
      handle.setAttribute("aria-controls", id);
      if (index === 1) handle.style.display = "none";
      main.append(handle);
      handles.push(handle);
    }
    root.append(main);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { sections: 300, items: 600 } }),
      writeState: (state) => written.push(state),
    });
    try {
      flushFrames();
      expect(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")).toBe("300px");
      expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe("");
      dispatchKey(handles[1]!, "ArrowRight");
      expect(written).toEqual([]);
      // Even a mistakenly visible handle cannot turn the shown-last level into a fixed pane.
      handles[1]!.style.display = "block";
      dispatchKey(handles[1]!, "End");
      expect(written).toEqual([]);
      expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe("");
    } finally {
      dispose();
    }
  });

  test("pane limits reserve only the layout contribution of visible level separators in the same Main", () => {
    Object.defineProperty(window, "matchMedia", {
      value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    });
    const { root } = workspace({ width: 1440 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    setRect(main, { width: 1200, height: 700 });
    const handles: HTMLButtonElement[] = [];
    for (const [index, id] of ["sections", "items", "item"].entries()) {
      const pane = document.createElement("section");
      pane.id = id;
      pane.className = "k2b-app-workspace__main-pane";
      pane.dataset.workspaceLevel = String(index + 1);
      pane.dataset.workspaceLevelLast = index === 2 ? "1 2 3" : "";
      pane.dataset.workspaceResizable = index === 2 ? "false" : "true";
      setRect(pane, { width: index === 0 ? 320 : 400, height: 700 });
      main.append(pane);
      if (index === 2) continue;
      const handle = document.createElement("button");
      handle.className = "k2b-app-workspace__resize";
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceMinSize = "240";
      handle.dataset.workspaceMaxSize = "720";
      handle.setAttribute("aria-controls", id);
      handle.style.marginLeft = handle.style.marginRight = index === 0 ? "0px" : "-10px";
      setRect(handle, { width: index === 0 ? 44 : 20, height: 700 });
      main.append(handle);
      handles.push(handle);
    }
    const nested = document.createElement("main");
    nested.className = "k2b-app-workspace__main";
    main.append(nested);
    for (const parent of [main, nested]) {
      const separator = document.createElement("button");
      separator.className = "k2b-app-workspace__resize";
      separator.dataset.appWorkspaceResize = "pane";
      separator.style.marginLeft = separator.style.marginRight = "0px";
      separator.hidden = parent === main;
      setRect(separator, { width: 44, height: 700 });
      parent.append(separator);
    }
    root.append(main);
    const dispose = installAppWorkspaceController({ root });
    try {
      flushFrames();
      expect(handles[0]!.getAttribute("aria-valuemax")).toBe("436"); // 1200 - 400 - 320 - 44
      // Negative margins cancel the mouse separator's width entirely.
      setRect(handles[0]!, { width: 20, height: 700 });
      handles[0]!.style.marginLeft = handles[0]!.style.marginRight = "-10px";
      resizeObservers.forEach((observer) => observer.trigger());
      flushFrames();
      expect(handles[0]!.getAttribute("aria-valuemax")).toBe("480");
      // Every visible separator contributes, including the sibling's.
      setRect(handles[1]!, { width: 44, height: 700 });
      handles[1]!.style.marginLeft = handles[1]!.style.marginRight = "0px";
      resizeObservers.forEach((observer) => observer.trigger());
      flushFrames();
      expect(handles[0]!.getAttribute("aria-valuemax")).toBe("436");
    } finally {
      dispose();
    }
  });

  test("level visibility changes reconcile separator values without a detail transition", async () => {
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({ matches: query === "(min-width: 64rem)", addEventListener() {}, removeEventListener() {} }),
    });
    const { root } = workspace({ width: 1024 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    setRect(main, { width: 816, height: 700 });
    const pane = document.createElement("section");
    pane.id = "sections";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceLevel = "1";
    pane.dataset.workspaceLevelShown = "1 2 3";
    pane.dataset.workspaceResizable = "true";
    // Happy DOM has no flex layout: mimic the width after switching levels.
    setDynamicRect(pane, () => ({ width: pane.dataset.workspaceLevelShown === "2 3" ? 360 : 300, height: 700 }));
    const handle = document.createElement("button");
    handle.className = "k2b-app-workspace__resize";
    handle.dataset.appWorkspaceResize = "pane";
    handle.dataset.workspacePanelId = "sections";
    handle.setAttribute("aria-controls", pane.id);
    main.append(pane, handle);
    root.append(main);
    const detail = document.createElement("aside");
    detail.className = "k2b-app-workspace__detail";
    let detailVisibilityReads = 0;
    // detailTransition reads hidden even when visibility has not changed.
    Object.defineProperty(detail, "hidden", {
      get: () => {
        detailVisibilityReads++;
        return false;
      },
    });
    root.append(detail);
    const dispose = installAppWorkspaceController({ root });
    try {
      flushFrames();
      flushFrames();
      expect(handle.getAttribute("aria-valuenow")).toBe("300");
      detailVisibilityReads = 0;
      pane.dataset.workspaceLevelShown = "2 3";
      await window.happyDOM.whenAsyncComplete();
      expect(frames.size).toBe(1);
      flushFrames();
      expect(handle.getAttribute("aria-valuenow")).toBe("360");
      expect(detailVisibilityReads).toBe(0);
      // The newly observed attribute must not enter the detail transition path,
      // even when it is set on a detail element.
      detail.dataset.workspaceLevelShown = "2 3";
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      expect(detailVisibilityReads).toBe(0);
    } finally {
      dispose();
    }
  });

  for (const reflow of [false, true])
    test(`keyboard resizing settles CSS-shrunk fixed levels to their rendered widths${reflow ? " through flex reflow" : ""}`, () => {
      Object.defineProperty(window, "matchMedia", {
        value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
      });
      const { root } = workspace({ width: 1440 });
      const main = document.createElement("main");
      main.className = "k2b-app-workspace__main";
      main.dataset.workspaceLevels = "";
      setRect(main, { width: 1200, height: 700 });
      const handles: HTMLButtonElement[] = [];
      for (const [index, [id, width]] of (
        [
          ["sections", 480],
          ["items", 400],
          ["item", 320],
        ] as const
      ).entries()) {
        const pane = document.createElement("section");
        pane.id = id;
        pane.className = `k2b-app-workspace__main-pane ${index === 2 ? "is-primary" : ""}`;
        pane.dataset.workspaceLevel = String(index + 1);
        pane.dataset.workspaceLevelLast = index === 2 ? "1 2 3" : "";
        pane.dataset.workspacePanelId = id;
        pane.dataset.workspaceResizable = index === 2 ? "false" : "true";
        setRect(pane, { width, height: 700 });
        if (reflow && index !== 2) {
          // Happy DOM has no flex layout: shrink the fixed bases into the 880 px left beside the primary.
          setDynamicRect(pane, () => {
            const sections = Number.parseFloat(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")) || 720;
            const items = Number.parseFloat(root.style.getPropertyValue("--k2b-workspace-pane-items-width")) || 640;
            return { width: ((index === 0 ? sections : items) * 880) / Math.max(880, sections + items), height: 700 };
          });
        }
        main.append(pane);
        if (index === 2) continue;
        const handle = document.createElement("button");
        handle.dataset.appWorkspaceResize = "pane";
        handle.dataset.workspacePanelId = id;
        handle.dataset.workspaceResizeEdge = "end";
        handle.dataset.workspaceDefaultSize = "320";
        handle.dataset.workspaceMinSize = "240";
        handle.dataset.workspaceMaxSize = "720";
        handle.setAttribute("aria-controls", id);
        main.append(handle);
        handles.push(handle);
      }
      root.append(main);
      const written: unknown[] = [];
      const dispose = installAppWorkspaceController({
        root,
        readState: () => ({ version: 2, paneWidths: { sections: 720, items: 640 } }),
        writeState: (state) => written.push(state),
      });
      try {
        flushFrames();
        expect(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")).toBe("720px");
        expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe("640px");
        const sectionsWidth = Math.round(main.querySelector<HTMLElement>("#sections")!.getBoundingClientRect().width);
        const itemsWidth = Math.round(main.querySelector<HTMLElement>("#items")!.getBoundingClientRect().width);
        dispatchKey(handles[0]!, "ArrowLeft");
        expect(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")).toBe(`${sectionsWidth - 8}px`);
        expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe(`${itemsWidth}px`);
        expect(written).toEqual([expect.objectContaining({ paneWidths: { sections: sectionsWidth - 8, items: itemsWidth } })]);
      } finally {
        dispose();
      }
    });

  test("a key step or drag that the limits stop keeps every level preference", () => {
    Object.defineProperty(window, "matchMedia", {
      value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    });
    const { root } = workspace({ width: 1440 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    setRect(main, { width: 800, height: 700 });
    // CSS has shrunk both stored widths (720 and 640) to the 240 px minimum.
    const handles: HTMLButtonElement[] = [];
    for (const [index, id] of ["sections", "items", "item"].entries()) {
      const pane = document.createElement("section");
      pane.id = id;
      pane.className = `k2b-app-workspace__main-pane ${index === 2 ? "is-primary" : ""}`;
      pane.dataset.workspaceLevel = String(index + 1);
      pane.dataset.workspaceLevelLast = index === 2 ? "1 2 3" : "";
      pane.dataset.workspacePanelId = id;
      pane.dataset.workspaceResizable = index === 2 ? "false" : "true";
      setRect(pane, { width: index === 2 ? 320 : 240, height: 700 });
      main.append(pane);
      if (index === 2) continue;
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceResizeEdge = "end";
      handle.dataset.workspaceDefaultSize = "320";
      handle.dataset.workspaceMinSize = "240";
      handle.dataset.workspaceMaxSize = "720";
      handle.setAttribute("aria-controls", id);
      main.append(handle);
      handles.push(handle);
    }
    root.append(main);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { sections: 720, items: 640 } }),
      writeState: (state) => written.push(state),
    });
    try {
      flushFrames();
      dispatchKey(handles[0]!, "ArrowLeft");
      dispatchKey(handles[0]!, "Home");
      for (const clientX of [610, 590]) {
        handles[0]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 600 }));
        window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 1, clientX }));
        flushFrames();
        window.dispatchEvent(new window.PointerEvent("pointerup", { pointerId: 1, clientX }));
        flushFrames();
      }
      expect(written).toEqual([]);
      expect(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")).toBe("720px");
      expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe("640px");
    } finally {
      dispose();
    }
  });

  test("a level without a separator keeps its width while a sibling resizes, and a press alone stores nothing", () => {
    Object.defineProperty(window, "matchMedia", {
      value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    });
    const { root } = workspace({ width: 1440 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    setRect(main, { width: 1200, height: 700 });
    // Happy DOM has no flex layout. The stylesheet keeps a level without a
    // separator at its width, so only the resizable level gives way to the
    // 880 px left beside the last level.
    const sectionsWidth = () =>
      Math.min(Number.parseFloat(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")) || 720, 880 - 320);
    let handle: HTMLButtonElement | undefined;
    for (const [index, id] of ["sections", "items", "item"].entries()) {
      const pane = document.createElement("section");
      pane.id = id;
      pane.className = `k2b-app-workspace__main-pane ${index === 2 ? "is-primary" : ""}`;
      pane.dataset.workspaceLevel = String(index + 1);
      pane.dataset.workspaceLevelLast = index === 2 ? "1 2 3" : "";
      pane.dataset.workspacePanelId = id;
      pane.dataset.workspaceResizable = index === 0 ? "true" : "false";
      if (index === 0) setDynamicRect(pane, () => ({ width: sectionsWidth(), height: 700 }));
      else setRect(pane, { width: 320, height: 700 });
      main.append(pane);
      if (index !== 0) continue;
      handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceResizeEdge = "end";
      handle.dataset.workspaceDefaultSize = "320";
      handle.dataset.workspaceMinSize = "240";
      handle.dataset.workspaceMaxSize = "720";
      handle.setAttribute("aria-controls", id);
      main.append(handle);
    }
    root.append(main);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { sections: 720 } }),
      writeState: (state) => written.push(state),
    });
    try {
      flushFrames();
      expect(sectionsWidth()).toBe(560);
      // A press and release without movement keeps the stored preference.
      handle!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 600 }));
      window.dispatchEvent(new window.PointerEvent("pointerup", { pointerId: 1, clientX: 600 }));
      flushFrames();
      expect(written).toEqual([]);
      expect(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")).toBe("720px");
      // The first movement fits the 720 px preference into 560 px. Canceling must restore the
      // original preference and leave the default of the neighbouring level alone.
      for (const painted of [false, true]) {
        handle!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 600, isPrimary: true }));
        window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 1, clientX: 584 }));
        if (painted) {
          flushFrames();
          expect(sectionsWidth()).toBe(544);
        }
        dispatchKey(handle!, "Escape");
        window.dispatchEvent(new window.PointerEvent("pointerup", { pointerId: 1, clientX: 584 }));
        flushFrames();
        expect(sectionsWidth()).toBe(560);
        expect(root.style.getPropertyValue("--k2b-workspace-pane-sections-width")).toBe("720px");
        expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe("");
        expect(written).toEqual([]);
      }
      dispatchKey(handle!, "ArrowLeft");
      expect(sectionsWidth()).toBe(552);
      expect(root.style.getPropertyValue("--k2b-workspace-pane-items-width")).toBe("");
      expect(written).toEqual([expect.objectContaining({ paneWidths: { sections: 552 } })]);
    } finally {
      dispose();
    }
  });

  test("a numeric level default recovers after reset in a narrow Main", () => {
    const { root } = workspace({ width: 1000 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    main.dataset.workspaceLevels = "";
    let mainWidth = 600;
    setDynamicRect(main, () => ({ width: mainWidth, height: 700 }));
    const pane = document.createElement("section");
    pane.id = "numeric-list";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceResizable = "true";
    pane.dataset.workspaceLevel = "1";
    pane.dataset.workspaceLevelLast = "";
    const variable = "--k2b-workspace-pane-list-width";
    // Emulate the level's CSS fit without replacing the configured preference.
    setDynamicRect(pane, () => ({
      width: Math.min(Number.parseFloat(root.style.getPropertyValue(variable)) || 640, mainWidth - 320),
      height: 700,
    }));
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "pane";
    handle.dataset.workspacePanelId = "list";
    handle.dataset.workspaceDefaultSize = "640";
    handle.setAttribute("aria-controls", pane.id);
    main.append(pane, handle);
    root.append(main);
    const dispose = installAppWorkspaceController({ root, readState: () => ({ version: 2, paneWidths: { list: 400 } }) });
    try {
      flushFrames();
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(pane.getBoundingClientRect().width).toBe(280);
      expect(root.style.getPropertyValue(variable)).toBe("640px");
      mainWidth = 1000;
      setRect(root, { width: 1400, height: 700 });
      resizeObservers.forEach((observer) => observer.trigger());
      flushFrames();
      expect(pane.getBoundingClientRect().width).toBe(640);
      expect(handle.getAttribute("aria-valuenow")).toBe("640");
    } finally {
      dispose();
    }
  });

  test("double-click resets a pane and preserves other pane preferences", () => {
    const { root } = workspace({ width: 1500 });
    const main = document.createElement("div");
    main.className = "k2b-app-workspace__main";
    setRect(main, { width: 1200, height: 700 });
    const pane = document.createElement("section");
    pane.id = "list-pane";
    pane.className = "k2b-app-workspace__main-pane";
    pane.dataset.workspaceResizable = "true";
    const variable = "--k2b-workspace-pane-list-width";
    setDynamicRect(pane, () => ({ width: Number.parseFloat(root.style.getPropertyValue(variable)) || 320, height: 700 }));
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "pane";
    handle.dataset.workspacePanelId = "list";
    handle.dataset.workspaceDefaultSize = "320";
    handle.dataset.workspaceMinSize = "200";
    handle.dataset.workspaceMaxSize = "720";
    handle.setAttribute("aria-controls", pane.id);
    main.append(pane, handle);
    root.append(main);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { list: 500, other: 420 } }),
      writeState: (state) => written.push(state),
    });
    try {
      flushFrames();
      expect(root.style.getPropertyValue(variable)).toBe("500px");
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      // Reconciliation applies the default width after removing the stored preference.
      expect(root.style.getPropertyValue(variable)).toBe("320px");
      expect(handle.getAttribute("aria-valuenow")).toBe("320");
      expect(written.at(-1)).toMatchObject({ paneWidths: { other: 420 } });
    } finally {
      dispose();
    }
  });

  test("double-click refits sibling panes around the default and preserves the primary minimum", () => {
    const { root } = workspace({ width: 1000 });
    const main = document.createElement("main");
    main.className = "k2b-app-workspace__main";
    setRect(main, { width: 1000, height: 700 });
    const variables = ["--k2b-workspace-pane-list-width", "--k2b-workspace-pane-other-width"];
    const handles: HTMLButtonElement[] = [];
    for (const [index, id] of ["list", "other"].entries()) {
      const pane = document.createElement("section");
      pane.id = `${id}-pane`;
      pane.className = "k2b-app-workspace__main-pane";
      pane.dataset.workspaceResizable = "true";
      setDynamicRect(pane, () => ({ width: Number.parseFloat(root.style.getPropertyValue(variables[index]!)) || 320, height: 700 }));
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "pane";
      handle.dataset.workspacePanelId = id;
      handle.dataset.workspaceDefaultSize = "320";
      handle.dataset.workspaceMinSize = "240";
      handle.dataset.workspaceMaxSize = "640";
      handle.setAttribute("aria-controls", pane.id);
      main.append(pane, handle);
      handles.push(handle);
    }
    const primary = document.createElement("section");
    primary.className = "k2b-app-workspace__main-primary";
    setDynamicRect(primary, () => ({
      width: 1000 - variables.reduce((total, variable) => total + Number.parseFloat(root.style.getPropertyValue(variable)), 0),
      height: 700,
    }));
    main.append(primary);
    root.append(main);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, paneWidths: { list: 240, other: 640 } }),
      writeState: (state) => written.push(state),
    });
    try {
      flushFrames();
      expect(variables.map((variable) => root.style.getPropertyValue(variable))).toEqual(["240px", "440px"]);
      expect(primary.getBoundingClientRect().width).toBe(320);
      handles[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      const fitted = fitAppWorkspacePaneSizes(
        [
          { desired: 320, min: 240 },
          { desired: 640, min: 240 },
        ],
        1000 - 320,
      );
      expect(variables.map((variable) => root.style.getPropertyValue(variable))).toEqual(fitted.map((width) => `${width}px`));
      expect(primary.getBoundingClientRect().width).toBe(320);
      expect(written.at(-1)).toMatchObject({ paneWidths: { other: 640 } });
    } finally {
      dispose();
    }
  });

  for (const bounds of [
    { width: 480, min: 176, max: 320, expected: 176, narrow: 176 },
    { width: 1800, min: 176, max: 200, expected: 200, narrow: 176 },
    { width: 1800, min: 240, max: 320, expected: 240, narrow: 240 },
  ])
    test(`sidebar reset respects space and configured bounds (${bounds.width}/${bounds.min}/${bounds.max})`, () => {
      const { root, handle, sidebar } = workspace({ width: bounds.width });
      const variable = "--k2b-workspace-sidebar-width";
      handle.dataset.workspaceDefaultSize = "208";
      handle.dataset.workspaceMinSize = String(bounds.min);
      handle.dataset.workspaceMaxSize = String(bounds.max);
      setDynamicRect(sidebar, () => ({ height: 700, width: Number.parseFloat(root.style.getPropertyValue(variable)) || 208 }));
      const written: unknown[] = [];
      const dispose = installAppWorkspaceController({
        root,
        readState: () => ({ version: 2, sidebarWidth: 184 }),
        writeState: (state) => written.push(state),
      });
      try {
        flushFrames();
        dispatchKey(handle, "Enter");
        expect(sidebar.getBoundingClientRect().width).toBe(bounds.expected);
        expect(handle.getAttribute("aria-valuenow")).toBe(String(bounds.expected));
        expect(written.at(-1)).not.toHaveProperty("sidebarWidth");
        handle.remove();
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(sidebar.getBoundingClientRect().width).toBe(bounds.expected);
        setRect(root, { height: 700, width: 1800 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        const restored = Math.min(bounds.max, Math.max(bounds.min, 208));
        expect(sidebar.getBoundingClientRect().width).toBe(restored);
        setRect(root, { height: 700, width: 480 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(sidebar.getBoundingClientRect().width).toBe(bounds.narrow);
        root.append(handle);
        setRect(root, { height: 700, width: 1800 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(handle.getAttribute("aria-valuenow")).toBe(String(restored));
      } finally {
        dispose();
      }
    });

  for (const inherited of [false, true])
    test(`double-click clears sidebar width and collapse state (inherited=${inherited})`, () => {
      const { root, handle, sidebar } = workspace({ collapsible: true, width: 1800 });
      const variable = "--k2b-workspace-sidebar-width";
      handle.dataset.workspaceDefaultSize = "208";
      setDynamicRect(sidebar, () => ({ height: 700, width: Number.parseFloat(root.style.getPropertyValue(variable)) || 208 }));
      const parent = document.createElement("div");
      document.body.append(parent);
      parent.append(root);
      const readStyle = getComputedStyle;
      if (inherited) {
        parent.style.setProperty(variable, "64px");
        // Happy DOM does not inherit custom properties in computed styles.
        globalThis.getComputedStyle = (element) => {
          const style = readStyle(element);
          if (element !== root) return style;
          const readProperty = style.getPropertyValue.bind(style);
          style.getPropertyValue = (name) =>
            name === variable ? root.style.getPropertyValue(name) || parent.style.getPropertyValue(name) : readProperty(name);
          return style;
        };
      }
      const written: unknown[] = [];
      const dispose = installAppWorkspaceController({
        root,
        readState: () => ({ version: 2, sidebarWidth: 300, sidebarCollapsed: true, detailWidths: { other: 420 } }),
        writeState: (state) => written.push(state),
      });
      try {
        flushFrames();
        expect(root.dataset.sidebarCollapsed).toBe("true");
        handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        flushFrames();
        expect(root.style.getPropertyValue(variable)).toBe("208px");
        expect(root.hasAttribute("data-sidebar-collapsed")).toBe(false);
        expect(handle.getAttribute("aria-valuenow")).toBe("208");
        expect(written.at(-1)).toEqual({ version: 2, detailWidths: { other: 420 } });
      } finally {
        dispose();
        globalThis.getComputedStyle = readStyle;
      }
    });

  for (const bounds of [
    { height: 480, min: 160, max: 560, expected: 240, narrow: 240 },
    { height: 1000, min: 160, max: 240, expected: 240, narrow: 240 },
    { height: 1000, min: 360, max: 560, expected: 360, narrow: 360 },
  ])
    test(`drawer reset respects space and configured bounds (${bounds.height}/${bounds.min}/${bounds.max})`, () => {
      const { root } = workspace({ height: bounds.height });
      const drawer = document.createElement("aside");
      drawer.id = "activity";
      drawer.className = "k2b-app-workspace__drawer";
      drawer.dataset.workspaceResizable = "true";
      const variable = "--k2b-workspace-drawer-activity-height";
      setDynamicRect(drawer, () => ({ height: Number.parseFloat(root.style.getPropertyValue(variable)) || 320, width: 1000 }));
      const handle = document.createElement("button");
      handle.dataset.appWorkspaceResize = "drawer";
      handle.dataset.workspacePanelId = "activity";
      handle.dataset.workspaceDefaultSize = "320";
      handle.dataset.workspaceMinSize = String(bounds.min);
      handle.dataset.workspaceMaxSize = String(bounds.max);
      handle.setAttribute("aria-controls", drawer.id);
      root.append(drawer, handle);
      const written: unknown[] = [];
      const dispose = installAppWorkspaceController({
        root,
        readState: () => ({ version: 2, drawerHeights: { activity: 200 } }),
        writeState: (state) => written.push(state),
      });
      try {
        flushFrames();
        dispatchKey(handle, "Enter");
        expect(drawer.getBoundingClientRect().height).toBe(bounds.expected);
        expect(handle.getAttribute("aria-valuenow")).toBe(String(bounds.expected));
        expect(written.at(-1)).toMatchObject({ drawerHeights: {} });
        handle.remove();
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(drawer.getBoundingClientRect().height).toBe(bounds.expected);
        setRect(root, { height: 1000, width: 1000 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        const restored = Math.min(bounds.max, Math.max(bounds.min, 320));
        expect(drawer.getBoundingClientRect().height).toBe(restored);
        setRect(root, { height: 480, width: 1000 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(drawer.getBoundingClientRect().height).toBe(bounds.narrow);
        root.append(handle);
        setRect(root, { height: 1000, width: 1000 });
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(handle.getAttribute("aria-valuenow")).toBe(String(restored));
      } finally {
        dispose();
      }
    });

  test("double-click clears only the selected drawer height", () => {
    const { root } = workspace({ height: 1000 });
    const drawer = document.createElement("aside");
    drawer.id = "activity";
    drawer.className = "k2b-app-workspace__drawer";
    drawer.dataset.workspaceResizable = "true";
    const variable = "--k2b-workspace-drawer-activity-height";
    setDynamicRect(drawer, () => ({ height: Number.parseFloat(root.style.getPropertyValue(variable)) || 240, width: 1000 }));
    root.append(drawer);
    const handle = document.createElement("button");
    handle.dataset.appWorkspaceResize = "drawer";
    handle.dataset.workspacePanelId = "activity";
    handle.dataset.workspaceDefaultSize = "240";
    handle.setAttribute("aria-controls", "activity");
    root.append(handle);
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, drawerHeights: { activity: 320, other: 280 } }),
      writeState: (state) => written.push(state),
    });
    try {
      flushFrames();
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(root.style.getPropertyValue(variable)).toBe("240px");
      expect(handle.getAttribute("aria-valuenow")).toBe("240");
      expect(written.at(-1)).toMatchObject({ drawerHeights: { other: 280 } });
    } finally {
      dispose();
    }
  });

  test("double-click resets only the selected detail width and writes the remaining state", () => {
    const { root, handle } = detailWorkspace();
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, detailWidths: { record: 500, other: 420 } }),
      writeState: (state) => written.push(state),
    });
    flushFrames();
    expect(root.style.getPropertyValue("--k2b-workspace-detail-record-width")).toBe("500px");
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(root.style.getPropertyValue("--k2b-workspace-detail-record-width")).toBe("416px");
    expect(handle.getAttribute("aria-valuenow")).toBe("416");
    expect(written.at(-1)).toMatchObject({ detailWidths: { other: 420 } });
    dispose();
  });

  test("double-click overrides an inherited persisted width with the default", () => {
    const { root, handle } = detailWorkspace();
    const parent = document.createElement("div");
    const variable = "--k2b-workspace-detail-record-width";
    parent.style.setProperty(variable, "500px");
    document.body.append(parent);
    parent.append(root);
    // happy-dom does not inherit custom properties in computed styles.
    const readStyle = getComputedStyle;
    globalThis.getComputedStyle = (element) => {
      const style = readStyle(element);
      if (element !== root) return style;
      const readProperty = style.getPropertyValue.bind(style);
      style.getPropertyValue = (name) =>
        name === variable ? root.style.getPropertyValue(name) || parent.style.getPropertyValue(name) : readProperty(name);
      return style;
    };
    const written: unknown[] = [];
    const dispose = installAppWorkspaceController({
      root,
      readState: () => ({ version: 2, detailWidths: { record: 500, other: 420 } }),
      writeState: (state) => written.push(state),
    });
    flushFrames();
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(root.style.getPropertyValue(variable)).toBe(`${APP_WORKSPACE_DETAIL_DEFAULT}px`);
    expect(written.at(-1)).toMatchObject({ detailWidths: { other: 420 } });
    expect(written.at(-1)).not.toMatchObject({ detailWidths: { record: 500 } });
    dispose();
  });

  test("sync prunes detached detail, title, and motion cleanup references", async () => {
    const { root, aside, item, title } = detailWorkspace({ open: false });
    const dispose = installAppWorkspaceController({ root: document });
    item.focus();
    detailKey(item, "Enter");
    aside.hidden = false;
    await window.happyDOM.whenAsyncComplete();
    flushFrames();
    flushFrames();
    root.remove();
    const inserted = detailWorkspace().root;
    await window.happyDOM.whenAsyncComplete();
    aside.style.setProperty("--k2b-workspace-detail-sheet-height", "123px");
    expect(() => dispose()).not.toThrow();
    expect(aside.style.getPropertyValue("--k2b-workspace-detail-sheet-height")).toBe("123px");
    expect(title.getAttribute("tabindex")).toBe("-1");
    expect(root.dataset.workspaceMotion).toBe("true");
    expect(inserted.dataset.workspaceMotion).toBeUndefined();
  });
});

describe("floating detail layout changes", () => {
  for (const mode of ["sheet", "drawer"]) {
    test(`${mode} touch drags leave controls and owned gestures alone`, () => {
      Object.defineProperty(window, "matchMedia", {
        value: (query: string) => ({
          matches: mode === "sheet" ? query === "(max-width: 63.999rem)" : query === "(min-width: 64rem)",
          addEventListener() {},
          removeEventListener() {},
        }),
      });
      const { root, aside, closed } = detailWorkspace();
      const range = document.createElement("input");
      range.type = "range";
      const owned = document.createElement("div");
      owned.style.setProperty("touch-action", "none");
      const text = document.createElement("span");
      text.textContent = "Gesture-owned text";
      owned.append(text);
      const otherAxis = document.createElement("div");
      otherAxis.style.setProperty("touch-action", mode === "sheet" ? "pan-left pan-right" : "pan-up pan-down");
      const plain = document.createElement("span");
      plain.textContent = "Plain text";
      aside.append(range, owned, otherAxis, plain);
      const dispose = installAppWorkspaceController({ root });
      const swipe = (target: HTMLElement) => {
        detailTouch(target, "touchstart", 0, 0);
        const move = detailTouch(target, "touchmove", mode === "drawer" ? 100 : 0, mode === "sheet" ? 100 : 0);
        flushFrames();
        detailTouch(target, "touchend", 100, 100);
        return move;
      };
      for (const target of [range, text, otherAxis]) {
        expect(swipe(target).defaultPrevented).toBe(false);
        expect(closed).toHaveLength(0);
      }
      for (const action of ["auto", "manipulation", "pan-x pan-y"]) {
        if (mode === "drawer") aside.dataset.workspaceDetailDrawer = "open";
        plain.style.setProperty("touch-action", action);
        expect(swipe(plain).defaultPrevented).toBe(true);
      }
      expect(closed).toHaveLength(mode === "sheet" ? 3 : 0);
      if (mode === "drawer") expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      dispose();
    });
  }

  test("phone sheet drag height is bounded by the viewport instead of Content", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({ matches: query === "(max-width: 63.999rem)", addEventListener() {}, removeEventListener() {} }),
    });
    const { root, content, aside } = detailWorkspace();
    setRect(content, { height: 200, width: 390 });
    setRect(aside, { height: 440, width: 390 });
    const grabber = document.createElement("button");
    grabber.className = "k2b-app-workspace__detail-grabber";
    aside.prepend(grabber);
    const dispose = installAppWorkspaceController({ root });
    grabber.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 9, clientY: 600 }));
    window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 9, clientY: -500 }));
    flushFrames();
    expect(aside.style.getPropertyValue("--k2b-workspace-detail-sheet-height")).toBe("792px");
    window.dispatchEvent(new window.PointerEvent("pointercancel", { pointerId: 9 }));
    dispose();
  });

  for (const [scrollOwner, bottom] of [
    ["document", 500],
    ["document", 300],
    ["Main", 500],
  ] as const) {
    test(`phone reveal scrolls ${scrollOwner} only for the overlap of an item ending at ${bottom}px`, async () => {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
      Object.defineProperty(window, "matchMedia", {
        value: (query: string) => ({ matches: query === "(max-width: 63.999rem)", addEventListener() {}, removeEventListener() {} }),
      });
      const { root, main, aside, item } = detailWorkspace({ open: false });
      Object.defineProperty(aside, "offsetHeight", { value: 440 });
      setRect(item, { width: 100, height: bottom });
      const scrolls: ScrollToOptions[] = [];
      if (scrollOwner === "Main") {
        main.style.overflowY = "auto";
        Object.defineProperties(main, { scrollHeight: { value: 1200 }, clientHeight: { value: 800 } });
      }
      const scroller = scrollOwner === "Main" ? main : document.scrollingElement;
      Object.defineProperty(scroller, "scrollBy", { value: (options: ScrollToOptions) => scrolls.push(options) });
      let reveals = 0;
      item.scrollIntoView = () => reveals++;
      const dispose = installAppWorkspaceController({ root });
      rememberPointer(item);
      aside.hidden = false;
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      // A document that scrolls both ways gets one call; a zero left keeps it in place sideways.
      expect(scrolls).toEqual(bottom === 500 ? [expect.objectContaining({ top: 148, behavior: "smooth" })] : []);
      expect(scrolls.every((scroll) => !scroll.left)).toBe(true);
      expect(reveals).toBe(0);
      dispose();
    });
  }

  test("anchors a selected row through reflow only when its scroll position was untouched", async () => {
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({ matches: query === "(min-width: 64rem)", addEventListener() {}, removeEventListener() {} }),
    });
    const { root, main, item, aside } = detailWorkspace({ open: false });
    main.style.overflowY = "auto";
    Object.defineProperties(main, { scrollHeight: { value: 1000 }, clientHeight: { value: 500 } });
    main.scrollTop = 100;
    Object.defineProperty(item, "getBoundingClientRect", { value: () => ({ top: (aside.hidden ? 100 : 180) - main.scrollTop }) });
    let reveals = 0;
    item.scrollIntoView = () => {
      reveals++;
    };
    const dispose = installAppWorkspaceController({ root });
    rememberPointer(item);
    aside.hidden = false;
    await window.happyDOM.whenAsyncComplete();
    expect(main.scrollTop).toBe(180);
    expect(reveals).toBe(0);
    flushFrames();
    expect(reveals).toBe(1);
    rememberPointer(aside);
    aside.hidden = true;
    await window.happyDOM.whenAsyncComplete();
    expect(main.scrollTop).toBe(100);
    rememberPointer(item);
    main.scrollTop = 120;
    aside.hidden = false;
    await window.happyDOM.whenAsyncComplete();
    expect(main.scrollTop).toBe(120);
    dispose();
  });

  test("anchors a closing panel only after its motion releases the detail column", async () => {
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({ matches: query === "(min-width: 64rem)", addEventListener() {}, removeEventListener() {} }),
    });
    const { root, main, item, aside } = detailWorkspace();
    root.dataset.workspaceMotion = "true";
    main.style.overflowY = "auto";
    Object.defineProperties(main, { scrollHeight: { value: 1000 }, clientHeight: { value: 500 } });
    main.scrollTop = 180;
    let columnReleased = false;
    Object.defineProperty(item, "getBoundingClientRect", {
      value: () => ({ top: (columnReleased ? 100 : 180) - main.scrollTop }),
    });
    const dispose = installAppWorkspaceController({ root });
    rememberPointer(item);
    aside.hidden = true;
    await window.happyDOM.whenAsyncComplete();
    expect(main.scrollTop).toBe(180);
    columnReleased = true;
    const transition = (propertyName: string) => {
      const event = new Event("transitionend", { bubbles: true });
      Object.defineProperty(event, "propertyName", { value: propertyName });
      return event;
    };
    root.dispatchEvent(transition("opacity"));
    aside.dispatchEvent(transition("--k2b-workspace-detail-track"));
    expect(main.scrollTop).toBe(180);
    root.dispatchEvent(transition("--k2b-workspace-detail-track"));
    expect(main.scrollTop).toBe(100);
    root.dispatchEvent(transition("--k2b-workspace-detail-track"));
    expect(main.scrollTop).toBe(100);
    dispose();
  });

  test("phone grabber drags settle at detents, suppress their click, and clean up on cancellation", () => {
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({ matches: query === "(max-width: 63.999rem)", addEventListener() {}, removeEventListener() {} }),
    });
    const { root, aside, closed } = detailWorkspace();
    const grabber = document.createElement("button");
    grabber.className = "k2b-app-workspace__detail-grabber";
    grabber.setAttribute("aria-pressed", "false");
    aside.prepend(grabber);
    setRect(aside, { height: 385, width: 390 });
    const dispose = installAppWorkspaceController({ root });
    grabber.click();
    expect(aside.dataset.workspaceDetailSheet).toBe("full");
    const drag = (dy: number, cancelled = false) => {
      grabber.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 9, clientY: 100 }));
      window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 9, clientY: 100 + dy }));
      flushFrames();
      expect(aside.dataset.workspaceDetailDragging).toBe("true");
      expect(aside.style.getPropertyValue("--k2b-workspace-detail-sheet-height")).not.toBe("");
      window.dispatchEvent(new window.PointerEvent(cancelled ? "pointercancel" : "pointerup", { pointerId: 9, clientY: 100 + dy }));
      grabber.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    };
    drag(100);
    expect(aside.dataset.workspaceDetailSheet).toBeUndefined();
    expect(closed).toHaveLength(0);
    drag(-100);
    expect(aside.dataset.workspaceDetailSheet).toBe("full");
    drag(100, true);
    expect(aside.dataset.workspaceDetailSheet).toBe("full");
    grabber.click();
    drag(100);
    expect(closed).toHaveLength(1);
    expect(aside.style.getPropertyValue("--k2b-workspace-detail-sheet-height")).toBe("");
    expect(aside.hasAttribute("data-workspace-detail-dragging")).toBe(false);
    dispose();
    expect(grabber.getAttribute("aria-pressed")).toBe("false");
  });

  test("detail resize limits include the root column and reserve its end inset", () => {
    const { root, content, handle } = detailWorkspace();
    setRect(root, { width: 900, height: 700 });
    setRect(content, { width: 480, height: 700 });
    const second = document.createElement("aside");
    second.className = "k2b-app-workspace__detail";
    setRect(second, { width: 416, height: 684 });
    content.append(second);
    const dispose = installAppWorkspaceController({ root });
    flushFrames();
    expect(handle.getAttribute("aria-valuemax")).toBe("572");
    dispose();
  });
});

test("opening a floating detail keeps a wide persisted sidebar within its own budget", async () => {
  const { root, aside, sidebar } = detailWorkspace({ open: false });
  setRect(root, { height: 700, width: 1024 });
  setRect(sidebar, { height: 700, width: 500 });
  const sidebarHandle = root.querySelector<HTMLElement>("[data-app-workspace-resize='sidebar']")!;
  sidebarHandle.dataset.workspaceMaxSize = "960";
  const dispose = installAppWorkspaceController({ root, readState: () => ({ version: 2, sidebarWidth: 500 }) });
  flushFrames();
  expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("500px");
  aside.hidden = false;
  await window.happyDOM.whenAsyncComplete();
  flushFrames();
  expect(root.style.getPropertyValue("--k2b-workspace-sidebar-width")).toBe("500px");
  expect(sidebarHandle.getAttribute("aria-valuemax")).toBe("704");
  dispose();
});

test("a nested workspace's Main chooses its own open detail instead of the surrounding aside", () => {
  const outer = detailWorkspace();
  const inner = detailWorkspace();
  outer.aside.append(inner.root);
  const dispose = installAppWorkspaceController({ root: document });
  detailKey(inner.item, "Escape");
  expect(inner.closed).toHaveLength(1);
  expect(outer.closed).toHaveLength(0);
  dispose();
});

describe("waiting detail drawers", () => {
  const mainRow = (item: HTMLElement) => {
    const row = document.createElement("div");
    item.replaceWith(row);
    row.append(item);
    return row;
  };
  const waitingWorkspace = () => {
    const fixture = detailWorkspace();
    const toggle = document.createElement("button");
    toggle.dataset.appWorkspaceDetailToggle = "";
    toggle.setAttribute("aria-controls", fixture.aside.id);
    toggle.setAttribute("aria-expanded", "false");
    fixture.content.insertBefore(toggle, fixture.handle);
    fixture.aside.style.setProperty("--k2b-workspace-detail-waiting", "1");
    return { ...fixture, toggle };
  };

  for (const form of ["column", "waiting", "phone"] as const) {
    test(`reopenable ${form} detail keeps app visibility, drawer state and focus separate`, async () => {
      if (form === "phone")
        Object.defineProperty(window, "matchMedia", {
          value: (query: string) => ({ matches: query === "(max-width: 63.999rem)", addEventListener() {}, removeEventListener() {} }),
        });
      const { root, aside, toggle, title } = waitingWorkspace();
      if (form !== "waiting") aside.style.removeProperty("--k2b-workspace-detail-waiting");
      aside.hidden = true;
      aside.dataset.workspaceDetailReopen = "true";
      toggle.dataset.workspaceDetailReopen = "true";
      let opens = 0;
      aside.addEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, () => {
        opens++;
        aside.hidden = false;
      });
      aside.addEventListener(APP_WORKSPACE_DETAIL_CLOSE_EVENT, () => {
        aside.hidden = true;
      });
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.focus();
        toggle.click();
        await window.happyDOM.whenAsyncComplete();
        expect(opens).toBe(1);
        expect(aside.hidden).toBe(false);
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(document.activeElement === title).toBe(true);
        detailKey(title, "Escape");
        await window.happyDOM.whenAsyncComplete();
        expect(aside.hidden).toBe(form !== "waiting");
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement === toggle).toBe(true);
        toggle.click();
        await window.happyDOM.whenAsyncComplete();
        expect(aside.hidden).toBe(false);
        // X closes application visibility, unlike parking a waiting drawer.
        title.focus();
        aside.dispatchEvent(new CustomEvent(APP_WORKSPACE_DETAIL_CLOSE_EVENT));
        await window.happyDOM.whenAsyncComplete();
        expect(aside.hidden).toBe(true);
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement === toggle).toBe(true);
        toggle.click();
        expect(aside.hidden).toBe(false);
      } finally {
        dispose();
      }
    });
  }

  for (const initiallyWaiting of [false, true]) {
    test(`a persistent toggle keeps pointer focus on resize into a column (waiting ${initiallyWaiting})`, () => {
      const { root, aside, toggle } = waitingWorkspace();
      aside.dataset.workspaceDetailReopen = "true";
      toggle.dataset.workspaceDetailReopen = "true";
      if (!initiallyWaiting) aside.style.removeProperty("--k2b-workspace-detail-waiting");
      const dispose = installAppWorkspaceController({ root });
      try {
        flushFrames();
        toggle.focus();
        aside.style.removeProperty("--k2b-workspace-detail-waiting");
        resizeObservers.forEach((observer) => observer.trigger());
        flushFrames();
        expect(document.activeElement === toggle).toBe(true);
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
      } finally {
        dispose();
      }
    });
  }

  test("a disappearing waiting-only toggle still hands focus to the returning column", () => {
    const { root, aside, toggle, title } = waitingWorkspace();
    const dispose = installAppWorkspaceController({ root });
    try {
      flushFrames();
      toggle.focus();
      aside.style.removeProperty("--k2b-workspace-detail-waiting");
      toggle.style.display = "none";
      resizeObservers.forEach((observer) => observer.trigger());
      flushFrames();
      expect(document.activeElement === title).toBe(true);
    } finally {
      dispose();
    }
  });

  for (const blocked of ["disabled", "app-rejected"] as const) {
    test(`reopening never reveals ${blocked} retained detail content`, () => {
      const { root, aside, toggle } = waitingWorkspace();
      aside.hidden = true;
      aside.dataset.workspaceDetailReopen = "true";
      toggle.dataset.workspaceDetailReopen = "true";
      toggle.disabled = blocked === "disabled";
      let opens = 0;
      aside.addEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, () => opens++);
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(opens).toBe(blocked === "disabled" ? 0 : 1);
        expect(aside.hidden).toBe(true);
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
      } finally {
        dispose();
      }
    });
  }

  test("nested and island controllers reopen only the owning detail once", async () => {
    const outer = waitingWorkspace();
    const inner = waitingWorkspace();
    inner.aside.id = "inner-detail-record";
    inner.toggle.setAttribute("aria-controls", inner.aside.id);
    inner.handle.setAttribute("aria-controls", inner.aside.id);
    const island = document.createElement("solid-island");
    island.append(inner.toggle, inner.handle, inner.aside);
    inner.content.append(island);
    outer.main.append(inner.root);
    for (const fixture of [outer, inner]) {
      fixture.aside.hidden = true;
      fixture.aside.dataset.workspaceDetailReopen = "true";
      fixture.toggle.dataset.workspaceDetailReopen = "true";
    }
    let innerOpens = 0;
    let outerOpens = 0;
    inner.aside.addEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, () => {
      innerOpens++;
      inner.aside.hidden = false;
    });
    outer.aside.addEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, () => {
      outerOpens++;
      outer.aside.hidden = false;
    });
    const parentDispose = installAppWorkspaceController({ root: document });
    const islandDispose = installAppWorkspaceController({ root: inner.root });
    try {
      inner.toggle.click();
      await window.happyDOM.whenAsyncComplete();
      expect(innerOpens).toBe(1);
      expect(outerOpens).toBe(0);
      expect(outer.aside.hidden).toBe(true);
      expect(inner.toggle.getAttribute("aria-expanded")).toBe("true");
      expect(outer.toggle.getAttribute("aria-expanded")).toBe("false");
    } finally {
      islandDispose();
      parentDispose();
    }
  });

  test("a closed selection-only detail never reopens retained content", () => {
    const { root, aside, toggle } = waitingWorkspace();
    aside.hidden = true;
    let opens = 0;
    aside.addEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, () => opens++);
    const dispose = installAppWorkspaceController({ root });
    try {
      toggle.click();
      expect(opens).toBe(0);
      expect(aside.hidden).toBe(true);
    } finally {
      dispose();
    }
  });

  for (const region of ["Main", "Detail"] as const) {
    for (const interaction of ["pointer", "keyboard"] as const) {
      test(`${region}'s ${interaction} request toggles a waiting drawer without closing the Detail`, async () => {
        const { root, main, aside, title, toggle, closed } = waitingWorkspace();
        aside.dataset.workspaceDetailChoice = "request";
        const control = document.createElement("button");
        control.setAttribute("aria-controls", `another-region ${aside.id}`);
        control.setAttribute("aria-pressed", "true");
        const icon = document.createElement("span");
        control.append(icon);
        (region === "Main" ? main : aside).append(control);
        let applicationClicks = 0;
        control.addEventListener("click", () => {
          applicationClicks++;
          aside.hidden = !aside.hidden;
        });
        const dispose = installAppWorkspaceController({ root });
        try {
          flushFrames();
          expect(control.getAttribute("aria-expanded")).toBe("false");
          const click = () => {
            control.focus();
            const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: interaction === "pointer" ? 1 : 0 });
            icon.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
          };
          click();
          expect(aside.dataset.workspaceDetailDrawer).toBe("open");
          expect(control.getAttribute("aria-expanded")).toBe("true");
          expect(document.activeElement === (interaction === "pointer" ? control : title)).toBe(true);
          click();
          expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
          expect(control.getAttribute("aria-expanded")).toBe("false");
          // A control inside the parked drawer leaves with it; focus goes to Details.
          expect(document.activeElement === (region === "Detail" ? toggle : control)).toBe(true);
          click();
          title.focus();
          detailKey(title, "Escape");
          await window.happyDOM.whenAsyncComplete();
          expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
          expect(control.getAttribute("aria-expanded")).toBe("false");
          expect(document.activeElement === toggle).toBe(true);
          expect(applicationClicks).toBe(0);
          expect(aside.hidden).toBe(false);
          expect(control.getAttribute("aria-pressed")).toBe("true");
          expect(closed).toHaveLength(0);
        } finally {
          dispose();
        }
        expect(control.hasAttribute("aria-expanded")).toBe(false);
      });
    }
  }

  for (const [interaction, init] of [
    ["Ctrl", { ctrlKey: true }],
    ["Meta", { metaKey: true }],
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
    ["middle button", { button: 1 }],
    ["secondary button", { button: 2 }],
    ["already prevented", {}],
  ] as const) {
    test(`${interaction} request clicks stay application-owned while waiting`, () => {
      const { root, main, aside } = waitingWorkspace();
      const control = document.createElement("a");
      control.href = "#detail";
      control.setAttribute("aria-controls", aside.id);
      main.append(control);
      let applicationClicks = 0;
      control.addEventListener("click", () => applicationClicks++);
      const dispose = installAppWorkspaceController({ root });
      try {
        flushFrames();
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...init });
        if (interaction === "already prevented") event.preventDefault();
        control.dispatchEvent(event);
        expect(applicationClicks).toBe(1);
        expect(event.defaultPrevented).toBe(interaction === "already prevented");
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(control.getAttribute("aria-expanded")).toBe("false");
      } finally {
        dispose();
      }
    });
  }

  for (const state of ["column", "closed", "phone", "unlinked", "other workspace", "sidebar", "head", "nested workspace"] as const) {
    test(`a request click stays application-owned in ${state}`, () => {
      const { root, main, aside, sidebar, content } = waitingWorkspace();
      const control = document.createElement("button");
      control.setAttribute("aria-controls", aside.id);
      control.setAttribute("aria-pressed", "true");
      main.append(control);
      if (state === "column") aside.style.removeProperty("--k2b-workspace-detail-waiting");
      if (state === "closed") aside.hidden = true;
      if (state === "phone") window.innerWidth = 390;
      if (state === "unlinked") control.removeAttribute("aria-controls");
      if (state === "other workspace") {
        const other = waitingWorkspace();
        other.aside.id = "other-detail";
        control.setAttribute("aria-controls", other.aside.id);
      }
      if (state === "sidebar") sidebar.append(control);
      if (state === "head") content.prepend(control);
      if (state === "nested workspace") {
        const nested = document.createElement("div");
        nested.dataset.k2bAppWorkspace = "";
        main.append(nested);
        nested.append(control);
      }
      let applicationClicks = 0;
      control.addEventListener("click", () => applicationClicks++);
      const expanded = spyOn(control, "setAttribute");
      const dispose = installAppWorkspaceController({ root });
      try {
        flushFrames();
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
        control.dispatchEvent(event);
        expect(applicationClicks).toBe(1);
        expect(event.defaultPrevented).toBe(false);
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(control.hasAttribute("aria-expanded")).toBe(false);
        expect(expanded.mock.calls.filter(([name]) => name === "aria-expanded")).toHaveLength(0);
      } finally {
        dispose();
      }
    });
  }

  for (const rendered of [null, "false", "true"]) {
    test(`request expansion restores the application's ${rendered ?? "absent"} attribute after waiting`, async () => {
      const { root, main, aside, toggle } = waitingWorkspace();
      const control = document.createElement("button");
      control.setAttribute("aria-controls", aside.id);
      control.setAttribute("aria-pressed", "true");
      if (rendered !== null) control.setAttribute("aria-expanded", rendered);
      main.append(control);
      const dispose = installAppWorkspaceController({ root });
      try {
        flushFrames();
        expect(control.getAttribute("aria-expanded")).toBe("false");
        toggle.click();
        await window.happyDOM.whenAsyncComplete();
        expect(control.getAttribute("aria-expanded")).toBe("true");
        parkWorkspaceDetailDrawers(root);
        await window.happyDOM.whenAsyncComplete();
        expect(control.getAttribute("aria-expanded")).toBe("false");
        aside.style.removeProperty("--k2b-workspace-detail-waiting");
        resizeObservers.forEach((observer) => observer.trigger());
        expect(control.getAttribute("aria-expanded")).toBe(rendered);
        aside.style.setProperty("--k2b-workspace-detail-waiting", "1");
        resizeObservers.forEach((observer) => observer.trigger());
        expect(control.getAttribute("aria-expanded")).toBe("false");
        aside.hidden = true;
        await window.happyDOM.whenAsyncComplete();
        expect(control.getAttribute("aria-expanded")).toBe(rendered === null ? null : "false");
        expect(control.getAttribute("aria-pressed")).toBe("true");
      } finally {
        dispose();
      }
    });
  }

  test("closing a parked Detail keeps the application's collapsed request expansion", async () => {
    const { root, main, aside } = waitingWorkspace();
    const control = document.createElement("button");
    control.setAttribute("aria-controls", aside.id);
    control.setAttribute("aria-expanded", "true");
    main.append(control);
    const dispose = installAppWorkspaceController({ root });
    try {
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      expect(control.getAttribute("aria-expanded")).toBe("false");
      control.setAttribute("aria-expanded", "false");
      aside.hidden = true;
      await window.happyDOM.whenAsyncComplete();
      expect(control.getAttribute("aria-expanded")).toBe("false");
    } finally {
      dispose();
    }
  });

  test("a control added while waiting restores its latest application-rendered expansion", async () => {
    const { root, main, aside } = waitingWorkspace();
    const dispose = installAppWorkspaceController({ root });
    try {
      const control = document.createElement("button");
      control.setAttribute("aria-controls", aside.id);
      main.append(control);
      await window.happyDOM.whenAsyncComplete();
      expect(control.getAttribute("aria-expanded")).toBe("false");
      control.setAttribute("aria-expanded", "true");
      await window.happyDOM.whenAsyncComplete();
      expect(control.getAttribute("aria-expanded")).toBe("false");
      control.removeAttribute("aria-controls");
      await window.happyDOM.whenAsyncComplete();
      expect(control.getAttribute("aria-expanded")).toBe("true");
    } finally {
      dispose();
    }
  });

  for (const interaction of ["pointer", "Enter", " ", "assistive"] as const) {
    test(`a parked open Detail reopens after a marked ${interaction} choice settles`, async () => {
      const { root, aside, item, title, toggle } = waitingWorkspace();
      let reveals = 0;
      item.scrollIntoView = () => reveals++;
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.click();
        detailKey(toggle, "Escape");
        if (interaction === "pointer") {
          rememberPointer(item);
          item.focus(); // Native pointer focus follows pointerdown before the click updates content.
        } else if (interaction === "assistive") item.click();
        else {
          item.focus();
          detailKey(item, interaction);
        }
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        // Selection may be on the item or its row, and may change in the click handler.
        if (interaction === "Enter") mainRow(item).setAttribute("aria-current", "page");
        else item.setAttribute("aria-selected", "true");
        title.textContent = "Another contact";
        if (interaction === "pointer") item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        // Space activates on release; a held key may span many frames first.
        if (interaction === " ") {
          flushFrames();
          flushFrames();
          expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
          item.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
        }
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        flushFrames();
        flushFrames(); // Reveal follows the drawer opening.
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(document.activeElement === (interaction === "pointer" ? item : title)).toBe(true);
        expect(reveals).toBe(1);
        parkWorkspaceDetailDrawers(root);
        title.textContent = "Live update after the one-shot watch";
        await window.happyDOM.whenAsyncComplete();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      } finally {
        dispose();
      }
    });
  }

  for (const interaction of ["pointer", "Enter", " ", "assistive"] as const) {
    test(`a parked Detail waits for a later mark after a ${interaction} choice`, async () => {
      const { root, aside, item, title, toggle } = waitingWorkspace();
      const row = mainRow(item);
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.click();
        detailKey(toggle, "Escape");
        item.focus();
        if (interaction === "pointer") {
          rememberPointer(item);
          item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        } else if (interaction === "assistive") item.click();
        else {
          detailKey(item, interaction);
          if (interaction === " ") item.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
        }
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        await Promise.resolve(); // The application's load finishes after the initial check.
        (interaction === "Enter" ? row : item).setAttribute("aria-current", "page");
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(document.activeElement === (interaction === "pointer" ? item : title)).toBe(true);
        if (interaction !== "pointer") {
          title.textContent = "Loaded contact";
          await window.happyDOM.whenAsyncComplete();
          expect(document.activeElement === title).toBe(true);
        }
      } finally {
        dispose();
      }
    });
  }

  for (const cancellation of ["pointer", "focus", "item removed", "dispose"] as const) {
    test(`a later mark does not reopen after ${cancellation} ends the wait`, async () => {
      const { root, main, aside, item } = waitingWorkspace();
      const other = document.createElement("button");
      document.body.append(other);
      const dispose = installAppWorkspaceController({ root });
      try {
        item.focus();
        detailKey(item, "Enter");
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        if (cancellation === "pointer") rememberPointer(other);
        if (cancellation === "focus") other.focus();
        if (cancellation === "item removed") item.remove();
        if (cancellation === "dispose") dispose();
        await window.happyDOM.whenAsyncComplete();
        if (cancellation === "item removed") main.append(item);
        item.setAttribute("aria-current", "page");
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      } finally {
        if (cancellation !== "dispose") dispose();
        other.remove();
      }
    });
  }

  test("a later mark on a disclosure button's row ends the wait without reopening", async () => {
    const { root, aside, item } = waitingWorkspace();
    const row = mainRow(item);
    item.setAttribute("aria-expanded", "false");
    const dispose = installAppWorkspaceController({ root });
    try {
      rememberPointer(item);
      item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flushFrames();
      flushFrames();
      await Promise.resolve();
      row.setAttribute("aria-current", "page");
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      // Rejecting the row is final, even if the control itself gains a mark later.
      item.setAttribute("aria-selected", "true");
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
    } finally {
      dispose();
    }
  });

  for (const gesture of [
    "click",
    "unmarked click",
    "false current",
    "secondary button",
    "cancelled",
    "cancelled after click",
    "roving row",
    "data-selected row",
    "modified click",
    "Main marked",
  ] as const) {
    test(`choosing the selected item again: ${gesture}`, async () => {
      const { root, main, aside, item, toggle } = waitingWorkspace();
      // A collection row with a roving tab index, as in FileGrid or DataTable.
      const row = document.createElement("div");
      row.tabIndex = -1;
      row.textContent = "Selected row";
      main.append(row);
      const target = gesture === "roving row" ? row : item;
      if (gesture === "false current") target.setAttribute("aria-current", "false");
      else if (gesture === "Main marked") main.setAttribute("aria-current", "page");
      // DataTable and Calendar mark their selected row or day with data-selected.
      else if (gesture === "data-selected row") mainRow(item).setAttribute("data-selected", "true");
      else if (gesture !== "unmarked click") target.setAttribute("aria-selected", "true");
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.click();
        detailKey(toggle, "Escape");
        target.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: gesture === "secondary button" ? 2 : 0,
            ctrlKey: gesture === "modified click",
          }),
        );
        if (gesture === "cancelled") target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
        else target.dispatchEvent(new MouseEvent("click", { bubbles: true, button: gesture === "secondary button" ? 2 : 0, detail: 1 }));
        if (gesture === "cancelled after click") target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
        flushFrames();
        flushFrames();
        const opens = gesture === "click" || gesture === "roving row" || gesture === "data-selected row";
        expect(aside.dataset.workspaceDetailDrawer).toBe(opens ? "open" : undefined);
      } finally {
        dispose();
      }
    });
  }

  for (const nested of ["disclosure button", "row link"] as const) {
    test(`a ${nested} inside a selected row ${nested === "row link" ? "reopens" : "leaves"} a parked Detail`, async () => {
      const { root, aside, item, toggle } = waitingWorkspace();
      const row = mainRow(item);
      row.setAttribute("aria-selected", "true");
      const control = document.createElement(nested === "row link" ? "a" : "button");
      if (nested === "row link") control.setAttribute("href", "#file");
      else control.setAttribute("aria-expanded", "false");
      row.append(control);
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.click();
        detailKey(toggle, "Escape");
        control.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        control.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, detail: 1 }));
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBe(nested === "row link" ? "open" : undefined);
      } finally {
        dispose();
      }
    });
  }

  test("a keyboard reopen moves focus to the title that replaces the previous one", async () => {
    const { root, aside, item, title, toggle } = waitingWorkspace();
    const dispose = installAppWorkspaceController({ root });
    try {
      toggle.click();
      detailKey(toggle, "Escape");
      item.focus();
      detailKey(item, "Enter");
      item.setAttribute("aria-selected", "true");
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBe("open");
      expect(document.activeElement === title).toBe(true);
      // The new selection's content arrives later and replaces the heading.
      const next = document.createElement("h2");
      next.textContent = "Loaded contact";
      title.replaceWith(next);
      await window.happyDOM.whenAsyncComplete();
      expect(document.activeElement === next).toBe(true);
    } finally {
      dispose();
    }
  });

  test("an unmarked toolbar click and a later live update keep an open Detail parked", async () => {
    const { root, main, aside, title } = waitingWorkspace();
    const toolbar = document.createElement("button");
    main.prepend(toolbar);
    const dispose = installAppWorkspaceController({ root });
    try {
      rememberPointer(toolbar);
      toolbar.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flushFrames();
      flushFrames();
      title.textContent = "Live contact update";
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
    } finally {
      dispose();
    }
  });

  test("Space on a selected native link leaves the Detail parked, while Enter reopens it", async () => {
    const { root, aside, item, title, toggle } = waitingWorkspace();
    const link = document.createElement("a");
    link.href = "#c";
    link.setAttribute("aria-current", "true");
    link.textContent = "Contact";
    item.replaceWith(link);
    const dispose = installAppWorkspaceController({ root });
    try {
      toggle.click();
      detailKey(toggle, "Escape");
      link.focus();
      detailKey(link, " ");
      link.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement === link).toBe(true);
      detailKey(link, "Enter");
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBe("open");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement === title).toBe(true);
    } finally {
      dispose();
    }
  });

  for (const selected of [false, true]) {
    for (const tabKind of ["tab", "tablist child"] as const) {
      test(`a ${tabKind} leaves a parked Detail and keyboard focus alone (already selected: ${selected})`, async () => {
        const { root, aside, item, toggle } = waitingWorkspace();
        if (tabKind === "tab") item.setAttribute("role", "tab");
        else mainRow(item).setAttribute("role", "tablist");
        item.setAttribute("aria-selected", String(selected));
        const dispose = installAppWorkspaceController({ root });
        try {
          toggle.click();
          detailKey(toggle, "Escape");
          rememberPointer(item);
          item.focus();
          item.setAttribute("aria-selected", "true");
          item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
          await window.happyDOM.whenAsyncComplete();
          flushFrames();
          flushFrames();
          expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
          detailKey(item, "Enter");
          item.click(); // A native keyboard click continues the same activation.
          await window.happyDOM.whenAsyncComplete();
          flushFrames();
          flushFrames();
          expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
          expect(toggle.getAttribute("aria-expanded")).toBe("false");
          expect(document.activeElement === item).toBe(true);
        } finally {
          dispose();
        }
      });
    }
  }

  test("a Detail turning visible after a tab click keeps waiting", async () => {
    const { root, aside, item } = waitingWorkspace();
    aside.hidden = true;
    mainRow(item).setAttribute("role", "tablist");
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", "true");
    const dispose = installAppWorkspaceController({ root });
    try {
      rememberPointer(item);
      item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      aside.hidden = false;
      await window.happyDOM.whenAsyncComplete();
      flushFrames();
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
    } finally {
      dispose();
    }
  });

  for (const mark of ["date", "time", "today", "selected day", "late selected day"] as const) {
    test(`${mark} is not a choice that reopens a parked Detail`, async () => {
      const { root, aside, item } = waitingWorkspace();
      if (mark !== "date" && mark !== "time") {
        item.setAttribute("role", "gridcell");
        item.dataset.calendarDayKey = "2026-10-18";
      }
      if (mark === "date" || mark === "time") item.setAttribute("aria-current", mark);
      if (mark === "today") item.setAttribute("aria-current", "date");
      const dispose = installAppWorkspaceController({ root });
      try {
        rememberPointer(item);
        item.focus();
        if (mark === "selected day") item.setAttribute("aria-selected", "true");
        item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        flushFrames();
        flushFrames();
        if (mark === "late selected day") {
          await Promise.resolve();
          item.setAttribute("aria-selected", "true");
        }
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(document.activeElement === item).toBe(true);
      } finally {
        dispose();
      }
    });
  }

  for (const mark of ["event", "ancestor"] as const) {
    test(`a selected calendar day does not hide a later ${mark} selection mark`, async () => {
      const { root, aside, item } = waitingWorkspace();
      const cell = mainRow(item);
      cell.setAttribute("role", "gridcell");
      cell.dataset.calendarDayKey = "2026-10-18";
      cell.setAttribute("aria-selected", "true");
      cell.setAttribute("aria-current", "date");
      const row = mainRow(cell);
      const dispose = installAppWorkspaceController({ root });
      try {
        rememberPointer(item);
        item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        (mark === "event" ? item : row).dataset.selected = "true";
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
      } finally {
        dispose();
      }
    });
  }

  for (const delayed of [false, true]) {
    test(`a request-only Detail ignores a link selection (delayed: ${delayed})`, async () => {
      const { root, aside, item, toggle } = waitingWorkspace();
      aside.dataset.workspaceDetailChoice = "request";
      const link = document.createElement("a");
      link.href = "#message";
      item.replaceWith(link);
      const dispose = installAppWorkspaceController({ root });
      try {
        toggle.click();
        detailKey(toggle, "Escape");
        rememberPointer(link);
        link.focus();
        if (!delayed) link.setAttribute("aria-current", "page");
        link.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        if (delayed) link.setAttribute("aria-current", "page");
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(document.activeElement === link).toBe(true);
        // Explicit Details requests still work after a selection.
        toggle.click();
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
      } finally {
        dispose();
      }
    });
  }

  for (const control of ["row", "link", "aria-pressed", "aria-expanded", "aria-controls"] as const) {
    test(`a request-only Detail turning visible after a ${control} click`, async () => {
      const { root, aside, item } = waitingWorkspace();
      aside.dataset.workspaceDetailChoice = "request";
      aside.hidden = true;
      const target = document.createElement(control === "link" ? "a" : control === "row" ? "div" : "button");
      if (control === "link") target.setAttribute("href", "#message");
      else if (control === "row") {
        target.tabIndex = 0;
        target.setAttribute("role", "row");
      } else target.setAttribute(control, control === "aria-controls" ? aside.id : "false");
      item.replaceWith(target);
      const dispose = installAppWorkspaceController({ root });
      try {
        rememberPointer(target);
        target.focus();
        target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        aside.hidden = false;
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBe(control === "row" || control === "link" ? undefined : "open");
        expect(document.activeElement === target).toBe(true);
      } finally {
        dispose();
      }
    });
  }

  for (const key of ["Enter", " "]) {
    test(`the native click after ${key} does not create a second choice`, async () => {
      const { root, aside, item, title, toggle } = waitingWorkspace();
      const dispose = installAppWorkspaceController({ root });
      const expanded = spyOn(toggle, "setAttribute");
      const focused = spyOn(title, "focus");
      const openings = () => expanded.mock.calls.filter(([name, value]) => name === "aria-expanded" && value === "true").length;
      try {
        item.focus();
        detailKey(item, key);
        flushFrames();
        if (key === " ") {
          item.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key }));
          item.click(); // Space's native click follows keyup in the same task.
          flushFrames();
        } else item.click();
        // The native click must not restart the key's two-frame check. Its first
        // choice now keeps waiting and may reopen once when the mark arrives.
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(frames.size).toBe(0);
        item.setAttribute("aria-current", "page");
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(openings()).toBe(1);
        expect(focused).toHaveBeenCalledTimes(1);
        expect(document.activeElement === title).toBe(true);
        parkWorkspaceDetailDrawers(root);
        item.click(); // A subsequent assistive click is its own activation.
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
        expect(openings()).toBe(2);
        expect(focused).toHaveBeenCalledTimes(2);
      } finally {
        expanded.mockRestore();
        focused.mockRestore();
        dispose();
      }
    });
  }

  test("a choice that another interaction replaced does not open a Detail that opens later", async () => {
    const { root, aside, item, title } = waitingWorkspace();
    // Focus leaves the workspace, for example to the host's search field.
    const other = document.createElement("button");
    other.textContent = "Elsewhere";
    document.body.append(other);
    aside.hidden = true;
    const dispose = installAppWorkspaceController({ root });
    try {
      item.focus();
      detailKey(item, "Enter");
      other.focus();
      aside.hidden = false;
      await window.happyDOM.whenAsyncComplete();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      expect(document.activeElement === other).toBe(true);
      expect(document.activeElement === title).toBe(false);
    } finally {
      dispose();
      other.remove();
    }
  });

  for (const cancellation of [
    "pointer",
    "Detail pointer",
    "key",
    "focus",
    "assistive elsewhere",
    "hidden",
    "removed",
    "not waiting",
    "dispose",
  ] as const) {
    test(`a pending ARIA check is cancelled by ${cancellation}`, async () => {
      const { root, aside, item, title } = waitingWorkspace();
      const outside = document.createElement("button");
      document.body.append(outside);
      const dispose = installAppWorkspaceController({ root });
      try {
        item.setAttribute("aria-selected", "true");
        rememberPointer(item);
        item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        if (cancellation === "pointer") rememberPointer(outside);
        if (cancellation === "Detail pointer") rememberPointer(title);
        if (cancellation === "key") detailKey(outside, "Tab");
        if (cancellation === "focus") outside.focus();
        if (cancellation === "assistive elsewhere") outside.click();
        if (cancellation === "hidden") aside.hidden = true;
        if (cancellation === "removed") aside.remove();
        if (cancellation === "not waiting") {
          aside.style.removeProperty("--k2b-workspace-detail-waiting");
          resizeObservers.forEach((observer) => observer.trigger());
          flushFrames();
        }
        if (cancellation === "dispose") dispose();
        await window.happyDOM.whenAsyncComplete();
        // Reusing the same aside must not revive an abandoned interaction.
        aside.hidden = false;
        if (!aside.isConnected) root.append(aside);
        aside.style.setProperty("--k2b-workspace-detail-waiting", "1");
        title.textContent = "Live contact update";
        await window.happyDOM.whenAsyncComplete();
        flushFrames();
        flushFrames();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      } finally {
        if (cancellation !== "dispose") dispose();
      }
    });
  }

  for (const source of ["Detail", "outside Main", "focus only", "editor Enter", "editor Space", "editor pointer"] as const) {
    test(`${source} does not choose an item`, async () => {
      const { root, main, aside, item, title } = waitingWorkspace();
      const input = document.createElement("input");
      main.append(input);
      const dispose = installAppWorkspaceController({ root });
      try {
        if (source === "Detail") rememberPointer(title);
        else if (source === "outside Main") rememberPointer(root);
        else if (source === "focus only") item.focus();
        else if (source === "editor pointer") rememberPointer(input);
        else detailKey(input, source === "editor Enter" ? "Enter" : " ");
        title.textContent = "Live contact update";
        await window.happyDOM.whenAsyncComplete();
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      } finally {
        dispose();
      }
    });
  }

  for (const interaction of ["pointer", "cancelled pointer", "keyboard", "assistive", "none", "focus only"] as const) {
    test(`a waiting detail opened after ${interaction} interaction uses the drawer only for a fresh Main selection`, async () => {
      const { root, aside, item, title, toggle, content } = waitingWorkspace();
      aside.hidden = true;
      const dispose = installAppWorkspaceController({ root });
      try {
        const chosen = interaction === "pointer" || interaction === "keyboard" || interaction === "assistive";
        if (interaction !== "none") {
          item.focus();
          if (interaction === "pointer" || interaction === "cancelled pointer") {
            rememberPointer(item);
            if (interaction === "cancelled pointer") item.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
            else item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
          } else if (interaction === "keyboard") detailKey(item, "Enter");
          else if (interaction === "assistive") item.click();
        }
        aside.hidden = false;
        await window.happyDOM.whenAsyncComplete();
        expect(aside.dataset.workspaceDetailDrawer).toBe(chosen ? "open" : undefined);
        expect(toggle.getAttribute("aria-expanded")).toBe(chosen ? "true" : "false");
        if (chosen) {
          expect(content.style.getPropertyValue("--k2b-detail-space")).toBe("416px");
          expect(document.activeElement === (interaction === "pointer" ? item : title)).toBe(true);
        }
      } finally {
        dispose();
      }
    });
  }

  test("parking affects only drawers under the requested root, and rescues only focus inside a drawer", () => {
    const first = waitingWorkspace();
    const second = waitingWorkspace();
    for (const fixture of [first, second]) {
      fixture.aside.dataset.workspaceDetailDrawer = "open";
      fixture.toggle.setAttribute("aria-expanded", "true");
    }
    first.close.focus();
    parkWorkspaceDetailDrawers(first.root);
    expect(first.aside.dataset.workspaceDetailDrawer).toBeUndefined();
    expect(first.toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement === first.toggle).toBe(true);
    expect(second.aside.dataset.workspaceDetailDrawer).toBe("open");
    first.item.focus();
    parkWorkspaceDetailDrawers();
    expect(document.activeElement === first.item).toBe(true);
    expect(second.toggle.getAttribute("aria-expanded")).toBe("false");
    expect(first.closed).toHaveLength(0);
    expect(second.closed).toHaveLength(0);
  });

  test("Escape parks from the drawer, toggle, Main, and body without asking the app to close", () => {
    const { root, aside, close, toggle, item, closed } = waitingWorkspace();
    const input = document.createElement("input");
    aside.append(input);
    const dispose = installAppWorkspaceController({ root });
    try {
      // Text entry keeps Escape for itself, as it does for every panel shortcut.
      aside.dataset.workspaceDetailDrawer = "open";
      input.focus();
      expect(detailKey(input, "Escape").defaultPrevented).toBe(false);
      expect(aside.dataset.workspaceDetailDrawer).toBe("open");
      for (const target of [close, toggle, item, document.body]) {
        aside.dataset.workspaceDetailDrawer = "open";
        toggle.setAttribute("aria-expanded", "true");
        target.focus();
        expect(detailKey(target, "Escape").defaultPrevented).toBe(true);
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement === toggle).toBe(true);
      }
      aside.style.display = "none";
      expect(detailKey(item, "Escape").defaultPrevented).toBe(false);
      expect(detailKey(item, "F6").defaultPrevented).toBe(false);
      expect(closed).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  test("the generic toggle keeps pointer focus, sends keyboard focus to the title, and supplies trail space", () => {
    const { root, aside, title, toggle, content, closed } = waitingWorkspace();
    const dispose = installAppWorkspaceController({ root });
    try {
      toggle.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      expect(aside.dataset.workspaceDetailDrawer).toBe("open");
      expect(document.activeElement === toggle).toBe(true);
      expect(content.style.getPropertyValue("--k2b-detail-space")).toBe("416px");
      toggle.click();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      expect(content.style.getPropertyValue("--k2b-detail-space")).toBe("");
      toggle.click();
      expect(document.activeElement === title).toBe(true);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(closed).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  for (const change of ["sidebar resize", "Main minimum"] as const) {
    test(`${change} refreshes waiting without a root resize`, async () => {
      const { root, aside, toggle } = waitingWorkspace();
      const dispose = installAppWorkspaceController({ root });
      try {
        flushFrames();
        flushFrames();
        toggle.click();
        expect(aside.dataset.workspaceDetailDrawer).toBe("open");
        aside.style.removeProperty("--k2b-workspace-detail-waiting");
        if (change === "sidebar resize") dispatchKey(root.querySelector('[data-app-workspace-resize="sidebar"]')!, "ArrowRight");
        else root.querySelector(".k2b-app-workspace__main")!.setAttribute("data-workspace-main-min", "760");
        await window.happyDOM.whenAsyncComplete();
        // A changed minimum is a DOM change and syncs at once; a drag syncs once per frame.
        if (change === "sidebar resize") {
          expect(aside.dataset.workspaceDetailDrawer).toBe("open");
          flushFrames();
        }
        expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
      } finally {
        dispose();
      }
    });
  }

  test("hidden details and a wider host clear drawer state", async () => {
    const { root, aside, toggle } = waitingWorkspace();
    const dispose = installAppWorkspaceController({ root });
    try {
      aside.dataset.workspaceDetailDrawer = "open";
      toggle.setAttribute("aria-expanded", "true");
      aside.hidden = true;
      await window.happyDOM.whenAsyncComplete();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      aside.hidden = false;
      aside.dataset.workspaceDetailDrawer = "open";
      toggle.setAttribute("aria-expanded", "true");
      aside.style.removeProperty("--k2b-workspace-detail-waiting");
      resizeObservers.forEach((observer) => observer.trigger());
      flushFrames();
      expect(aside.dataset.workspaceDetailDrawer).toBeUndefined();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    } finally {
      dispose();
    }
  });
});
