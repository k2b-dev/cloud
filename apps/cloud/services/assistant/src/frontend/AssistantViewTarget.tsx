import { resolveCloudUrl } from "@k2b/cloud/browser/resource-links";
import { cloudResourceHref } from "@k2b/cloud/contracts";
import { Button, IconButton, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { viewForDraft } from "./composer-session";
import { assistantMessages } from "./messages";

type View = ReturnType<typeof viewForDraft>;

/** Only Core's permission-checked label is shown, and only after the person starts writing. */
export default function AssistantViewTarget(props: { bound: View; available: View; disabled: boolean; change: (view: View) => void }) {
  const locale = useLocale();
  const t = () => assistantMessages.resolve([locale()]).t;
  const [label, setLabel] = createSignal<string>();
  // Edits invalidate the composer session on every keystroke. Only a new target needs a title lookup.
  const pinned = createMemo(() => props.bound?.open[0]);
  const changed = () => {
    const current = props.available?.open[0];
    return current?.type !== pinned()?.type || current?.id !== pinned()?.id;
  };
  createEffect(() => {
    const ref = pinned();
    setLabel(undefined);
    if (!ref) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void resolveCloudUrl(cloudResourceHref(ref), { signal: controller.signal }).then((found) => {
      if (!controller.signal.aborted && found?.ref.type === ref.type && found.ref.id === ref.id) setLabel(found.title);
    });
  });
  const title = () => label() || (changed() ? t().panelPreviousTarget : t().panelThisTarget);
  return (
    <Show when={props.bound || props.available}>
      <div class="flex flex-wrap items-center gap-1 px-3 py-1 text-sm" data-view-target="">
        <Show when={props.bound}>
          <div class="flex min-w-0 max-w-full items-center gap-1">
            <i class="ti ti-pin shrink-0" aria-hidden="true" />
            <span class="truncate" title={title()} aria-live="polite">
              {t().panelTarget} <strong>{title()}</strong>
            </span>
            <IconButton size="xs" label={t().panelRemoveTarget} disabled={props.disabled} onClick={() => props.change(null)}>
              <i class="ti ti-x" aria-hidden="true" />
            </IconButton>
          </div>
        </Show>
        <Show when={changed() && props.available}>
          <Button size="sm" variant="ghost" disabled={props.disabled} onClick={() => props.change(props.available)}>
            {t().panelChooseTarget}
          </Button>
        </Show>
      </div>
    </Show>
  );
}
