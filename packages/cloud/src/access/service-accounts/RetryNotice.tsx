import { Notice } from "@k2b/ui/v2";
import { type JSX, onCleanup, onMount } from "solid-js";

const CONTROL = ":is(a[href], button, input, select, textarea, [tabindex='0']):not(:disabled)";

/**
 * Something could not be read again, and "Try again" reads it once more. The notice goes when that helps, and its button with
 * it: the focus then moves on to the first control beside the notice and does not fall to the page.
 */
export function RetryNotice(props: { title: string; label: string; onRetry: () => void; children: JSX.Element }) {
  onMount(() =>
    onCleanup(() => {
      const beside = document.activeElement?.closest("[data-k2-part='Notice']")?.parentElement;
      queueMicrotask(() => {
        if (beside?.isConnected && document.activeElement === document.body) beside.querySelector<HTMLElement>(CONTROL)?.focus();
      });
    }),
  );
  return (
    <Notice tone="warn" title={props.title} actions={[{ label: props.label, onClick: () => props.onRetry() }]}>
      {props.children}
    </Notice>
  );
}
