import { replaceUrl } from "@k2b/ssr/nav";
import { Button, SegmentedControl } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { CodeView } from "./CodeView";
import { matters, printCode, type Template, type Value } from "./code/template";
import { fitPicture } from "./fit";
import { OptionRow } from "./OptionRow";
import type { Option } from "./options";
import type { Place } from "./showcase";
import { type Chosen, retryChoice, variantSlug, variantValues, writeChoice } from "./values";

export type ShowcaseProps = {
  /** The component's name. */
  name: string;
  /** Where the example runs alone. */
  stage: string;
  start: Chosen;
  variants: Readonly<Record<string, Chosen>>;
  defaults: Chosen;
  options: Option[];
  template: Template;
  /** Each variant drawn on the server; one without a picture runs in a small window. */
  tiles: Readonly<Record<string, string>>;
  /** What the address asked for. */
  first: { variant: string; values: Chosen };
  height: number;
  /** Where the example stands. */
  place: Place;
  screen?: boolean;
  /** The part fills its window, so its tile shows the whole window. */
  whole?: boolean;
};

const PHONE = 390;
const TABLET = 768;
const DESKTOP = 1024;
const LEAST = 320;
/** Below this width the page is a phone itself: the preview takes its width and shows the phone layout. */
const NARROW = 600;

const sameTheme = (frame: HTMLIFrameElement | undefined) => {
  const root = frame?.contentDocument?.documentElement;
  if (!root) return;
  const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
  root.classList.remove("dark", "light");
  root.classList.add(theme);
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
};

function Stage(props: {
  of: ShowcaseProps;
  values: Chosen;
  device: string;
  onDevice: (device: string) => void;
  onReady: () => void;
  onRetry: () => void;
}) {
  let room!: HTMLDivElement;
  let sheet!: HTMLDivElement;
  let frame!: HTMLIFrameElement;
  // The first address stays: every later choice goes to the running example.
  const src = `${props.of.stage}${writeChoice(props.of, props.of.first.variant, props.of.first.values)}`;
  const [size, setSize] = createSignal<{ room: number; height: number; narrow: boolean }>();
  const [free, setFree] = createSignal<number>();
  const [held, setHeld] = createSignal<number>();
  onMount(() => {
    const read = () =>
      setSize({
        room: room.clientWidth,
        height: sheet.clientHeight,
        narrow: (room.closest(".ui-demo")?.clientWidth ?? room.clientWidth) < NARROW,
      });
    read();
    const resize = new ResizeObserver(read);
    resize.observe(room);
    resize.observe(sheet);
    const retry = () => props.onRetry();
    frame.addEventListener("showcase-retry", retry);
    const theme = new MutationObserver(() => sameTheme(frame));
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    if (frame.contentDocument?.readyState === "complete" && frame.contentWindow?.showcaseChanged) props.onReady();
    onCleanup(() => {
      resize.disconnect();
      frame.removeEventListener("showcase-retry", retry);
      theme.disconnect();
    });
  });
  createEffect(
    on(
      () => JSON.stringify(props.values),
      () => frame.contentWindow?.showcaseChanged?.(),
      { defer: true },
    ),
  );
  const available = () => size()?.room ?? 0;
  const narrow = () => size()?.narrow ?? false;
  const most = () => (props.of.screen && !narrow() ? Math.max(DESKTOP, available()) : available());
  const width = () => {
    if (narrow() || props.device === "desktop") return most();
    if (props.device === "free") return Math.min(most(), free() ?? most());
    return props.device === "tablet" ? TABLET : PHONE;
  };
  /** Beside the options there is no room for a desktop window: the sheet then shows the middle of one. */
  const crop = () => !props.of.screen && !narrow() && available() < DESKTOP && width() === most();
  const scale = () => held() ?? Math.min(1, available() / Math.max(1, width()));
  const set = (next: number) => {
    const value = Math.round(Math.max(LEAST, Math.min(most(), next)));
    setFree(value);
    props.onDevice(value === most() ? "desktop" : "free");
  };
  const drag = (event: PointerEvent & { currentTarget: HTMLElement }, side: 1 | -1) => {
    event.preventDefault();
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    const from = event.clientX;
    const start = width();
    const ratio = scale();
    setHeld(ratio);
    const move = (next: PointerEvent) => set(start + (side * 2 * (next.clientX - from)) / ratio);
    grip.addEventListener("pointermove", move);
    grip.addEventListener(
      "lostpointercapture",
      () => {
        setHeld(undefined);
        grip.removeEventListener("pointermove", move);
      },
      { once: true },
    );
  };
  const Grip = (grip: { side: 1 | -1 }) => (
    <button
      type="button"
      class="ui-demo__grip"
      data-side={grip.side === 1 ? "end" : "start"}
      role="slider"
      aria-label="Preview width"
      aria-valuemin={LEAST}
      aria-valuemax={most()}
      aria-valuenow={width()}
      aria-valuetext={`${width()} px`}
      tabindex={grip.side === 1 ? 0 : -1}
      title="Drag to change the width"
      onPointerDown={(event) => drag(event, grip.side)}
      onDblClick={() => props.onDevice("desktop")}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 100 : 10;
        if (event.key === "ArrowLeft") set(width() - step);
        else if (event.key === "ArrowRight") set(width() + step);
        else return;
        event.preventDefault();
      }}
    />
  );
  return (
    <div class="ui-demo__ground" style={{ "--stage-height": `${props.of.height}px` }} data-measured={size() ? "" : undefined}>
      <div class="ui-demo__room" ref={room}>
        <div
          class="ui-demo__place"
          data-held={held() !== undefined ? "" : undefined}
          style={{ width: size() ? `${width() * scale()}px` : undefined }}
        >
          <div class="ui-demo__ruler" aria-hidden="true">
            <span>
              {crop() ? "Desktop" : `${width()} px`}
              <Show when={scale() < 0.995}>
                <i> shown at {Math.round(scale() * 100)} %</i>
              </Show>
            </span>
          </div>
          <div class="ui-demo__sheet" ref={sheet}>
            <iframe
              ref={frame}
              title={`${props.of.name} preview`}
              // The browser draws an island again; a frame that was already loading would start twice.
              src={isServer ? undefined : src}
              data-values={JSON.stringify(props.values)}
              onLoad={() => {
                sameTheme(frame);
                props.onReady();
              }}
              style={
                size() && {
                  width: `${crop() ? DESKTOP : width()}px`,
                  "margin-left": crop() ? `${(available() - DESKTOP) / 2}px` : undefined,
                  height: `${(size()?.height ?? props.of.height) / scale()}px`,
                  transform: scale() < 1 ? `scale(${scale()})` : undefined,
                }
              }
            />
          </div>
          <Grip side={-1} />
          <Grip side={1} />
        </div>
      </div>
    </div>
  );
}

function Tile(props: { of: ShowcaseProps; name: string; chosen: boolean; ready: boolean; onChoose: () => void }) {
  let frame: HTMLIFrameElement | undefined;
  onMount(() => {
    if (!frame) return;
    const theme = new MutationObserver(() => sameTheme(frame));
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    onCleanup(() => theme.disconnect());
  });
  return (
    <label class="ui-demo__tile">
      <input type="radio" name="variant" checked={props.chosen} aria-label={props.name} onClick={props.onChoose} />
      <Show
        when={props.of.tiles[props.name]}
        fallback={
          <span class="ui-demo__picture" data-window={props.of.whole ? "whole" : "part"} inert>
            <iframe
              ref={frame}
              title={props.name}
              tabindex={-1}
              loading="lazy"
              src={props.ready ? `${props.of.stage}?variant=${variantSlug(props.name)}` : undefined}
              onLoad={() => sameTheme(frame)}
            />
          </span>
        }
      >
        {(html) => (
          <span
            class="k2-ui ui-demo__picture"
            data-place={props.of.place}
            inert
            innerHTML={html()}
            ref={(picture) => onMount(() => fitPicture(picture))}
          />
        )}
      </Show>
      <span class="ui-demo__caption">{props.name}</span>
    </label>
  );
}

/** Values that show whether an option does anything at the moment. */
const valuesOf = (option: Option): Value[] =>
  option.kind === "switch"
    ? [true, false]
    : option.kind === "number"
      ? [option.min, option.max]
      : option.kind === "pick"
        ? option.values.map((choice) => choice.value)
        : option.kind === "icon"
          ? option.values
          : ["", "Other words"];

/** The live example of a component: preview, variants, options and the code that runs. */
export default function Showcase(props: ShowcaseProps) {
  const [variant, setVariant] = createSignal(props.first.variant);
  const [values, setValues] = createSignal<Chosen>(props.first.values);
  const [device, setDevice] = createSignal("desktop");
  const [run, setRun] = createSignal(0);
  const [ready, setReady] = createSignal(false);
  const address = createMemo(() => writeChoice(props, variant(), values()));
  const changed = () => address() !== writeChoice(props, variant(), variantValues(props, variant()));
  const code = createMemo(() => printCode(props.template, values(), props.defaults));
  const choose = (name: string) => {
    setVariant(name);
    setValues(variantValues(props, name));
    setRun(run() + 1);
  };
  const change = (name: string, value: Value) => setValues({ ...values(), [name]: value });
  const retry = () => {
    const next = retryChoice(props, variant(), values());
    setVariant(next.variant);
    setValues(next.values);
    replaceUrl(`${location.pathname}${writeChoice(props, next.variant, next.values)}${location.hash}`);
  };
  // The address follows, so a link or a reload brings back the same example. Safari limits how often it may change.
  createEffect(
    on(
      address,
      (query) => {
        const timer = setTimeout(() => replaceUrl(`${location.pathname}${query}${location.hash}`), 250);
        onCleanup(() => clearTimeout(timer));
      },
      { defer: true },
    ),
  );
  return (
    <div class="ui-demo" role="group" aria-label={`${props.name} example`}>
      <div class="ui-demo__grid" data-screen={props.screen ? "" : undefined}>
        <div class="ui-demo__stage">
          <div class="ui-demo__head ui-demo__head--stage">
            <div class="k2-ui">
              <SegmentedControl
                compact
                label="Preview width"
                value={device()}
                onChange={setDevice}
                options={[
                  { value: "desktop", label: "Desktop", icon: "device-desktop" },
                  { value: "tablet", label: "Tablet", icon: "device-tablet" },
                  { value: "phone", label: "Phone", icon: "device-mobile" },
                ]}
              />
            </div>
            <a class="ui-demo__open" href={`${props.stage}${address()}`} target="_blank" rel="noopener" title="Open in a new tab">
              <i class="ti ti-external-link" aria-hidden="true" />
              <span>Open in a new tab</span>
            </a>
          </div>
          <Stage of={props} values={values()} device={device()} onDevice={setDevice} onReady={() => setReady(true)} onRetry={retry} />
        </div>
        <div class="ui-demo__variants">
          <div class="ui-demo__tiles" role="radiogroup" aria-label="Variants">
            <For each={Object.keys(props.variants)}>
              {(name) => <Tile of={props} name={name} chosen={variant() === name} ready={ready()} onChoose={() => choose(name)} />}
            </For>
          </div>
        </div>
        <div class="ui-demo__options">
          <div class="ui-demo__head">
            <h2>Options</h2>
            <div class="k2-ui ui-demo__reset" data-on={changed() ? "" : undefined}>
              <Button variant="ghost" icon="arrow-back-up" disabled={!changed()} onClick={() => choose(variant())}>
                Reset
              </Button>
            </div>
          </div>
          <div class="ui-demo__list">
            <For each={props.options}>
              {(option) => {
                const active = createMemo(() => matters(props.template, values(), props.defaults, option.name, valuesOf(option)));
                return (
                  <div class="ui-demo__row" data-switch={option.kind === "switch" ? "" : undefined} inert={!active()}>
                    <OptionRow option={option} value={values()[option.name]} onChange={(value) => change(option.name, value)} />
                  </div>
                );
              }}
            </For>
          </div>
        </div>
        <CodeView code={code()} run={run()} />
      </div>
    </div>
  );
}
