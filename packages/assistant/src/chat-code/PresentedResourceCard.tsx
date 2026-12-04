import type { CloudAiPresentedResource } from "@k2b/cloud/ai/browser";
import type { CloudResourceRef } from "@k2b/cloud/contracts/resource-reference";
import { Button, useLocale } from "@k2b/ui";
import { createResource, onCleanup, Show } from "solid-js";
import { readPresentedResource } from "./read-presented-resource";
import { workspaceMessages } from "./workspace-messages";

/** A stored tool result contributes identity only; its card is the current provider reader's presentation. */
export function PresentedResourceCard(props: { reference: CloudResourceRef; open: (resource: CloudAiPresentedResource) => void }) {
  const locale = useLocale();
  const t = () => workspaceMessages.resolve([locale()]).t;
  const request = new AbortController();
  onCleanup(() => request.abort());
  const [resource, { refetch }] = createResource(
    () => (typeof window === "undefined" ? false : JSON.stringify(props.reference)),
    () => readPresentedResource(props.reference, request.signal),
  );
  return (
    <Show
      when={resource.state === "ready" ? resource() : undefined}
      fallback={
        <div role="status">
          {resource.error ? t().resourceUnavailable : t().resource}
          <Show when={resource.error}>
            <Button variant="ghost" onClick={() => void refetch()}>
              {t().resourceRetry}
            </Button>
          </Show>
        </div>
      }
    >
      {(current) => (
        <Button variant="ghost" align="start" onClick={() => props.open(current())}>
          <i class={current().icon ?? "ti ti-link"} aria-hidden="true" />
          <span>
            {current().title}
            <Show when={current().preview}>
              <span class="block text-sm font-normal text-dimmed">{current().preview}</span>
            </Show>
          </span>
        </Button>
      )}
    </Show>
  );
}
