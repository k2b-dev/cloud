import type { Page } from "playwright";

const prefix = "[resize-observer-evidence] ";

/**
 * Opt-in provenance for native resize-loop errors (#5024). Install before navigation.
 * Records native entries and registrations without reading layout or scheduling frames.
 * Only after the browser reports an error do we inspect current rectangles. The error
 * still reaches pageErrors(); evidence is forwarded across document navigations.
 */
export const recordResizeObservers = async (page: Page): Promise<void> => {
  page.on("console", (message) => {
    if (message.text().startsWith(prefix)) console.info(message.text());
  });
  await page.addInitScript((prefix) => {
    const Native = window.ResizeObserver;
    type Target = {
      box: ResizeObserverBoxOptions;
      active: boolean;
      registered: { at: number; stack: string };
      last?: { at: number; contentRect: { width: number; height: number }; contentBox: object[]; borderBox: object[] };
    };
    type Observer = {
      stack: string;
      callback: string;
      live: WeakSet<Element>;
      count: number;
      droppedTargets: number;
      targets: Map<WeakRef<Element>, Target>;
    };
    // Keep diagnostics bounded even when a page mounts and disposes many observers.
    const observers = new Map<number, Observer>();
    const recent: { at: number; type: string; id?: number; [key: string]: unknown }[] = [];
    let next = 0;
    let droppedObservers = 0;
    let droppedLiveObservers = 0;
    let droppedEvents = 0;
    let reported = false;
    let delivering: number | undefined;
    const name = (element: Element) =>
      `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${[...element.classList].map((part) => `.${part}`).join("")}`.slice(
        0,
        180,
      );
    const stack = () => (new Error().stack ?? "").slice(0, 1200);
    const note = (event: { type: string; id?: number; [key: string]: unknown }) => {
      recent.push({ at: performance.now(), ...event });
      if (recent.length > 32) {
        recent.shift();
        droppedEvents += 1;
      }
    };
    const retain = (id: number, record: Observer) => {
      if (observers.has(id)) return;
      observers.set(id, record);
      if (observers.size <= 16) return;
      const idle = [...observers].filter(([key, item]) => key !== id && item.count === 0);
      const unmentioned = idle.find(([key]) => !recent.some((item) => item.type === "deliver" && item.id === key));
      const evicted = unmentioned ?? idle[0] ?? [...observers][0]!;
      observers.delete(evicted[0]);
      droppedObservers += 1;
      if (evicted[1].count > 0) droppedLiveObservers += 1;
    };
    for (const type of ["click", "change", "popstate", "resize", "DOMContentLoaded"]) {
      addEventListener(type, (event) => note({ type, target: event.target instanceof Element ? name(event.target) : undefined }), true);
    }
    window.ResizeObserver = class extends Native {
      private readonly id: number;
      private readonly record: Observer;

      constructor(callback: ResizeObserverCallback) {
        const id = ++next;
        const record: Observer = {
          stack: stack(),
          callback: callback.toString().slice(0, 800),
          targets: new Map(),
          live: new WeakSet(),
          count: 0,
          droppedTargets: 0,
        };
        super((entries, observer) => {
          for (const entry of entries) {
            const target = [...record.targets].find(([ref]) => ref.deref() === entry.target)?.[1];
            const boxes = (sizes: readonly ResizeObserverSize[]) => sizes.map(({ inlineSize, blockSize }) => ({ inlineSize, blockSize }));
            if (target)
              target.last = {
                at: performance.now(),
                contentRect: { width: entry.contentRect.width, height: entry.contentRect.height },
                contentBox: boxes(entry.contentBoxSize),
                borderBox: boxes(entry.borderBoxSize),
              };
          }
          note({ type: "deliver", id, targets: entries.slice(0, 24).map((entry) => name(entry.target)) });
          const previous = delivering;
          delivering = id;
          try {
            callback.call(observer, entries, observer);
          } finally {
            delivering = previous;
          }
        });
        this.id = id;
        this.record = record;
        retain(id, record);
      }

      override observe(target: Element, options?: ResizeObserverOptions) {
        super.observe(target, options);
        retain(this.id, this.record);
        const box = options?.box ?? "content-box";
        const previous = [...this.record.targets].find(([ref]) => ref.deref() === target);
        const registered = { at: performance.now(), stack: stack() };
        if (!this.record.live.has(target)) this.record.count += 1;
        this.record.live.add(target);
        if (previous) this.record.targets.delete(previous[0]);
        this.record.targets.set(new WeakRef(target), {
          box,
          active: true,
          registered,
          last: previous?.[1].active && previous[1].box === box ? previous[1].last : undefined,
        });
        if (this.record.targets.size > 12) {
          const idle = [...this.record.targets].find(([ref, saved]) => !ref.deref() || !saved.active);
          this.record.targets.delete(idle?.[0] ?? this.record.targets.keys().next().value!);
          this.record.droppedTargets += 1;
        }
        note({ type: "observe", id: this.id, target: name(target), delivering });
      }

      override unobserve(target: Element) {
        super.unobserve(target);
        if (this.record.live.delete(target)) this.record.count -= 1;
        const saved = [...this.record.targets].find(([ref]) => ref.deref() === target)?.[1];
        if (saved) saved.active = false;
        note({ type: "unobserve", id: this.id, target: name(target), delivering });
      }

      override disconnect() {
        super.disconnect();
        this.record.live = new WeakSet();
        this.record.count = 0;
        for (const saved of this.record.targets.values()) saved.active = false;
        note({ type: "disconnect", id: this.id, delivering });
      }
    };
    window.addEventListener("error", (event) => {
      if (reported || !event.message.startsWith("ResizeObserver loop")) return;
      reported = true;
      console.info(
        prefix +
          JSON.stringify({
            kind: "error",
            message: event.message,
            url: location.href,
            recent,
            droppedEvents,
            droppedObservers,
            droppedLiveObservers,
          }),
      );
      const mentioned = new Set(recent.filter((item) => item.type === "deliver").map((item) => item.id));
      for (const [id, observer] of observers) {
        if (observer.count === 0 && !mentioned.has(id)) continue;
        const report = {
          kind: "observer",
          id,
          stack: observer.stack,
          callback: observer.callback,
          activeTargets: observer.count,
          droppedTargets: observer.droppedTargets,
          targets: [...observer.targets].flatMap(([ref, target]) => {
            const element = ref.deref();
            if (!element) return [];
            // All style/geometry reads are after the native error. CSS boxes are untransformed;
            // the rectangle also shows transforms. Non-numeric inline sizes stay unknown.
            const style = getComputedStyle(element);
            const scrollbars =
              element instanceof HTMLElement
                ? {
                    width:
                      element.offsetWidth -
                      element.clientWidth -
                      Number.parseFloat(style.borderLeftWidth) -
                      Number.parseFloat(style.borderRightWidth),
                    height:
                      element.offsetHeight -
                      element.clientHeight -
                      Number.parseFloat(style.borderTopWidth) -
                      Number.parseFloat(style.borderBottomWidth),
                  }
                : undefined;
            const horizontal = style.writingMode.startsWith("horizontal");
            const content = ["width", "height"].map((axis) => {
              const sides = axis === "width" ? ["Left", "Right"] : ["Top", "Bottom"];
              const padding = sides.reduce(
                (sum, side) => sum + Number.parseFloat(style.getPropertyValue(`padding-${side.toLowerCase()}`)),
                0,
              );
              const border = sides.reduce(
                (sum, side) => sum + Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)),
                0,
              );
              const size = Number.parseFloat(style.getPropertyValue(axis));
              return { content: style.boxSizing === "border-box" ? size - padding - border : size, padding, border };
            });
            const box = (border: boolean) => {
              if (element.getClientRects().length === 0) return { inlineSize: 0, blockSize: 0 };
              // These CSS lengths do not reconstruct native boxes for SVG, inline or collapsed table parts.
              if (!(element instanceof HTMLElement) || style.display === "inline" || style.borderCollapse === "collapse") return null;
              // Rounded client/offset sizes can differ fractionally; a real scrollbar makes content unknown.
              if (!border && scrollbars && (scrollbars.width > 1 || scrollbars.height > 1)) return null;
              const sizes = content.map((axis) => axis.content + (border ? axis.padding + axis.border : 0));
              return { inlineSize: sizes[horizontal ? 0 : 1], blockSize: sizes[horizontal ? 1 : 0] };
            };
            return [
              {
                target: name(element),
                connected: element.isConnected,
                box: target.box,
                active: target.active,
                registered: target.registered,
                last: target.last,
                atError: {
                  contentBox: box(false),
                  borderBox: box(true),
                  scrollbars,
                  transform: style.transform,
                  rect: element.getBoundingClientRect().toJSON(),
                },
              },
            ];
          }),
        };
        // Separate bounded records keep any one console line small enough for CI logs.
        console.info(prefix + JSON.stringify(report));
      }
    });
  }, prefix);
};
