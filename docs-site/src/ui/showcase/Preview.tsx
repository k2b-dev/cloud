import { DocCode, SegmentedControl, SelectChip } from "@k2b/ui";
import { Button, Tabs } from "@k2b/ui/v2";
import { createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";

const browser = { value: "browser", label: "Browser", title: "Browser", icon: "ti ti-browser" } as const;
const tablet = { value: "tablet", label: "Tablet", title: "Tablet", icon: "ti ti-device-tablet" } as const;
const phone = { value: "phone", label: "Smartphone", title: "Smartphone", icon: "ti ti-device-mobile" } as const;
const devices = [browser, tablet, phone];
export type PreviewDevice = (typeof devices)[number]["value"];

/** One compact menu per example dimension. Only the view switch uses tabs. */
export function PreviewChoice<T extends string>(props: {
  label: "State" | "Variant" | "Example";
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div class="k2b-ui ui-preview__choice">
      <SelectChip<T>
        aria-label={props.label}
        stableWidth
        position="bottom-left"
        value={props.value}
        options={props.options.slice()}
        onValueChange={props.onChange}
      />
    </div>
  );
}

type PreviewProps = {
  title: string;
  children: JSX.Element;
  tools?: JSX.Element;
  source?: () => string;
  json?: () => string;
  reset?: () => void;
  open?: string;
  initialDevice?: PreviewDevice;
  /** A complete screen runs in its own viewport at a fixed width. Inline samples resize in place. */
  onViewport?: (device: PreviewDevice) => void;
  codeAnchor?: string;
};

/** One set of controls for live examples. Keep the live subtree mounted while reading or copying its source. */
export function Preview(props: PreviewProps) {
  const [device, setDevice] = createSignal<PreviewDevice>(props.initialDevice ?? "browser");
  const [tab, setTab] = createSignal<"preview" | "code" | "json">("preview");
  const preview = () => tab() === "preview";
  const pick = (next: PreviewDevice) => {
    setDevice(next);
    props.onViewport?.(next);
  };
  // The chart article has an existing outline link and shared links to its code.
  onMount(() => {
    if (!props.codeAnchor) return;
    const restore = () => setTab(location.hash === `#${props.codeAnchor}` ? "code" : "preview");
    restore();
    window.addEventListener("hashchange", restore);
    onCleanup(() => window.removeEventListener("hashchange", restore));
  });
  const switchTab = (next: "preview" | "code" | "json") => {
    setTab(next);
    if (!props.codeAnchor) return;
    const url = new URL(location.href);
    url.hash = next === "code" ? props.codeAnchor : "live";
    history.replaceState(history.state, "", url);
  };
  return (
    <div class="ui-preview" role="group" aria-label={props.title} id={props.codeAnchor} data-device={device()} data-tab={tab()}>
      <div class="ui-preview__bar">
        <Show when={props.source || props.json} fallback={<span class="ui-preview__label">Preview</span>}>
          <div class="k2-ui ui-preview__tabs">
            <Tabs
              label={`${props.title}: preview or code`}
              items={[
                { label: "Preview", icon: "eye", current: preview(), onClick: () => switchTab("preview") },
                ...(props.source ? [{ label: "Code", icon: "code", current: tab() === "code", onClick: () => switchTab("code") }] : []),
                ...(props.json ? [{ label: "JSON", icon: "braces", current: tab() === "json", onClick: () => switchTab("json") }] : []),
              ]}
            />
          </div>
        </Show>
        <div class="ui-preview__tools">{props.tools}</div>
        <div class="ui-preview__actions">
          <div class="k2b-ui ui-preview__devices">
            <SegmentedControl<PreviewDevice>
              ariaLabel="Preview device"
              size="sm"
              options={devices}
              value={device}
              onValueChange={pick}
              disabled={!preview()}
            />
          </div>
          <Show when={props.reset}>
            <div class="k2-ui">
              <Button
                icon="refresh"
                label="Reset preview"
                title="Reset preview"
                variant="ghost"
                disabled={!preview()}
                onClick={props.reset}
              />
            </div>
          </Show>
          <Show when={props.open}>
            {(href) => (
              <a class="ui-preview__open" href={href()} target="_blank" rel="noopener" title="Open in a new tab">
                <i class="ti ti-external-link" aria-hidden="true" />
                <span>Open in a new tab</span>
              </a>
            )}
          </Show>
        </div>
      </div>
      <div class="ui-preview__stage" hidden={!preview()}>
        {props.children}
      </div>
      <Show when={!preview()}>
        <div class="k2b-ui ui-preview__code">
          <DocCode
            code={(tab() === "json" ? props.json?.() : props.source?.()) ?? ""}
            language={tab() === "json" ? "js" : "tsx"}
            copy
            lineNumbers
          />
        </div>
      </Show>
    </div>
  );
}
