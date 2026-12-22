import { PageTrail } from "@k2b/cloud/ssr/islands";
import { Button } from "@k2b/ui";
import { Show } from "solid-js";
import type { RowAttributes } from "./FileList";

/** One way up for both views. The parent stays available when the folder is empty or scrolled. */
export default function FolderHeading(props: {
  up: { name: string; ariaLabel: string; action: () => void } | null;
  opening?: boolean;
  drop?: RowAttributes;
}) {
  return (
    <div class="filesv2-folder-path">
      <Show when={props.up}>
        {(up) => (
          <>
            <div class="filesv2-folder-path__target" {...props.drop}>
              <Button
                variant="ghost"
                aria-label={up().ariaLabel}
                aria-keyshortcuts="Alt+ArrowUp Backspace"
                title={up().ariaLabel}
                onClick={() => up().action()}
              >
                <i class={props.opening ? "ti ti-loader-2 animate-spin" : "ti ti-arrow-up"} aria-hidden="true" />
                <span class="filesv2-folder-path__name">{up().name}</span>
              </Button>
            </div>
            <i class="ti ti-chevron-right" aria-hidden="true" />
          </>
        )}
      </Show>
      <PageTrail />
    </div>
  );
}
