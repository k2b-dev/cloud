import { enhanceNotebookCharts } from "@k2b/editor/markdown/notebook-charts";
import { useLocale } from "@k2b/ui";
import { createEffect, For, onCleanup } from "solid-js";
import { notebookChartOptions } from "../../../../lib/chart-options";
import { notebookWorkspaceMessages } from "../../messages";
import { type DiffRow, foldUnchanged } from "./version-history";

/**
 * A saved version as the reader sees it: what stands above the note's title, then its rendered Markdown with its charts. It stands inside the
 * version pane's `Canvas`, so it keeps the note's own typography.
 */
export const VersionContent = (props: { look: string; html: string }) => {
  const locale = useLocale();
  return (
    <div class="nb-version">
      <div class="mx-auto w-full max-w-4xl p-4">
        <article
          class="notebook-book-content"
          innerHTML={props.look + props.html}
          ref={(element) =>
            // User effects run after the render effect that writes the version's HTML.
            createEffect(() => {
              void (props.look + props.html);
              onCleanup(enhanceNotebookCharts(element, locale(), notebookChartOptions));
            })
          }
        />
      </div>
    </div>
  );
};

/**
 * The changes between two versions as the mockup draws them (cloud-dev/notebooks-v2-mockup v1, screen 3;
 * versions.port.css): each changed line tinted, the old one struck through, with one unchanged line around it, and
 * each longer unchanged stretch as one quiet line that says how many lines it holds.
 */
export const VersionDiff = (props: { rows: DiffRow[] }) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return (
    <div class="nb-vdiff">
      <For each={foldUnchanged(props.rows)}>
        {(item) =>
          item.kind === "gap" ? (
            <div class="nb-dgap">{t().unchangedLines({ count: item.count })}</div>
          ) : (
            <div class="nb-dl" data-diff={item.row.kind} data-heading={/^#{1,6}\s/.test(item.row.value) ? "" : undefined}>
              <span class="sr-only">{item.row.kind === "added" ? "+" : item.row.kind === "removed" ? "-" : ""}</span>
              {item.row.value.replace(/^#{1,6}\s+/, "") || " "}
            </div>
          )
        }
      </For>
    </div>
  );
};
