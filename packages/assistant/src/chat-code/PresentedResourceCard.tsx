import type { CloudAiPresentedResource } from "@k2b/cloud/ai/browser";
import type { CloudResourceReference } from "@k2b/cloud/contracts/resource-reference";
import { Button, useLocale } from "@k2b/ui";
import { createResource, createSignal, onCleanup, onMount, Show } from "solid-js";
import { readPresentedResource } from "./read-presented-resource";
import { workspaceMessages } from "./workspace-messages";

/** SSR uses the delivered label; only the mounted client reads the current provider presentation. */
export function PresentedResourceCard(props: { reference: CloudResourceReference; open: (resource: CloudAiPresentedResource) => void }) {
  const locale = useLocale();
  const t = () => workspaceMessages.resolve([locale()]).t;
  const request = new AbortController();
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  onCleanup(() => request.abort());
  const [resource, { refetch }] = createResource(
    () => mounted() && JSON.stringify(props.reference),
    () => readPresentedResource(props.reference, request.signal),
  );
  return (
    <Show
      when={resource.state === "ready" ? resource() : undefined}
      fallback={
        <div class="assistant-presented-resource" role="status">
          <span class="truncate">{resource.error ? t().resourceUnavailable : (props.reference.title ?? t().resource)}</span>
          <Show when={resource.error}>
            <Button variant="ghost" onClick={() => void refetch()}>
              {t().resourceRetry}
            </Button>
          </Show>
        </div>
      }
    >
      {(current) => (
        <Button class="assistant-presented-resource" variant="ghost" align="start" onClick={() => props.open(current())}>
          <i class={current().icon ?? "ti ti-link"} aria-hidden="true" />
          <span class="min-w-0">
            <span class="block truncate">{current().title}</span>
            <Show when={current().preview}>
              <span class="block truncate text-sm font-normal text-dimmed">{current().preview}</span>
            </Show>
          </span>
        </Button>
      )}
    </Show>
  );
}
