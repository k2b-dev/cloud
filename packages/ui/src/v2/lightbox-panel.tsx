import { createEffect, createUniqueId, For, type JSX, on, onCleanup, Show } from "solid-js";
import { useDialog } from "./behavior/overlays";
import { Button } from "./button";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { tipText } from "./tips";

export type PanelTab = "pages" | "details";
const TABS: readonly PanelTab[] = ["pages", "details"];

type PanelProps = {
  /** The chosen tab; a file without pages has none, only its details. */
  tab: PanelTab | undefined;
  onTab: (tab: PanelTab) => void;
  onClose: () => void;
  children: JSX.Element;
};

/**
 * Safari gives a pressed button no focus. It takes it here before it answers, so the arrow keys go on from it and never
 * turn to the next file.
 */
const focusPressed = {
  capture: true,
  handleEvent({ target }: MouseEvent) {
    if (target instanceof Element) target.closest<HTMLElement>("button")?.focus({ preventScroll: true });
  },
};

/** The head with the tabs or the title and the way to close, and the content under it. */
const Parts = (props: PanelProps & { below?: boolean }): JSX.Element => {
  const t = useLightboxMessages();
  const id = createUniqueId();
  const step = (event: KeyboardEvent) => {
    const { key } = event;
    if (!props.tab || !/^(?:ArrowLeft|ArrowRight|Home|End)$/.test(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const next = key === "Home" ? "pages" : key === "End" ? "details" : props.tab === "pages" ? "details" : "pages";
    props.onTab(next);
    if (event.currentTarget instanceof Element) event.currentTarget.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  };
  return (
    <>
      <div class="k2-lightbox-panel-head">
        <Show when={props.tab} fallback={<b id={`${id}-details`}>{t().details}</b>}>
          <div class="k2-lightbox-panel-tabs" role="tablist" aria-label={t().details} on:keydown={step} on:click={focusPressed}>
            <For each={TABS}>
              {(tab) => (
                <button
                  type="button"
                  role="tab"
                  id={`${id}-${tab}`}
                  aria-controls={id}
                  data-k2-tip={tipText(t()[tab])}
                  aria-selected={props.tab === tab}
                  tabIndex={props.tab === tab ? 0 : -1}
                  onClick={() => props.onTab(tab)}
                >
                  {t()[tab]}
                </button>
              )}
            </For>
          </div>
        </Show>
        <Button
          variant="ghost"
          icon={props.below ? "x" : "layout-sidebar-right-collapse"}
          label={t().detailsClose}
          onClick={() => props.onClose()}
        />
      </div>
      <div
        class="k2-lightbox-panel-body"
        id={id}
        on:click={focusPressed}
        {...{ role: props.tab ? "tabpanel" : "group", "aria-labelledby": `${id}-${props.tab ?? "details"}` }}
      >
        {props.children}
      </div>
    </>
  );
};

/** The panel beside the file: the same width and place for every file, whatever it shows. */
export const LightboxPanel = (props: PanelProps & { ref: (panel: HTMLElement) => void; file: unknown }): JSX.Element => {
  const t = useLightboxMessages();
  let panel!: HTMLElement;
  /**
   * What has the focus in here. It can leave with the file it belongs to; the keys then stay in the panel, unless the
   * file's own view took the focus, as a PDF does when a newer state has no such page any more.
   */
  let held: Element | undefined;
  createEffect(
    on(
      () => [props.file, props.tab],
      () =>
        queueMicrotask(() => {
          if (held && !held.isConnected && document.activeElement === document.body) panel.focus({ preventScroll: true });
        }),
      { defer: true },
    ),
  );
  return (
    <aside
      ref={(element) => {
        panel = element;
        props.ref(element);
      }}
      class="k2-lightbox-panel"
      data-k2-part="Lightbox.Panel"
      aria-label={t().details}
      tabIndex={-1}
      onFocusIn={(event) => {
        held = event.target;
      }}
      onFocusOut={(event) => {
        if (event.relatedTarget instanceof Node && !panel.contains(event.relatedTarget)) held = undefined;
      }}
    >
      <Parts tab={props.tab} onTab={props.onTab} onClose={props.onClose}>
        {props.children}
      </Parts>
    </aside>
  );
};

/** The same panel from below, for a narrow viewer. Its button in the head opens it; core closes it as every sheet. */
export const LightboxSheet = (props: PanelProps & { open: boolean; onOpenChange: (open: boolean) => void; button: HTMLElement }) => {
  const t = useLightboxMessages();
  const sheet = useDialog(() => ({ open: props.open, onOpenChange: props.onOpenChange, presentation: "sheet" }));
  onCleanup(sheet.bindTrigger(props.button));
  return (
    <sheet.Popup
      class="k2-dialog k2-lightbox-below"
      data-k2-part="Lightbox.Panel"
      aria-label={t().details}
      backdrop={{ class: "k2-backdrop" }}
    >
      <div class="k2-dialog-grip" aria-hidden="true" />
      <Parts below tab={props.tab} onTab={props.onTab} onClose={props.onClose}>
        {props.children}
      </Parts>
    </sheet.Popup>
  );
};
