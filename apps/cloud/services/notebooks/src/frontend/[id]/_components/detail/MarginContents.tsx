import { useLocale } from "@k2b/ui";
import { createMemo, createSignal, Index, Show } from "solid-js";
import { notebookWorkspaceMessages } from "../../messages";
import type { TocItem } from "./toc";

/** The same initial number of headings in the margin and in the details. */
export const OUTLINE_OPEN = 12;

/** On wide pages the free margin offers section jumps. Book uses the article's anchors, Write uses source positions. */
export function MarginContents(props: { items: readonly TocItem[]; current?: string | null; onOpen?: (id: string) => void }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [expanded, setExpanded] = createSignal(false);
  const items = createMemo(() => props.items.filter((item) => item.level > 1 && item.id));
  const rows = createMemo(() => (expanded() ? items() : items().slice(0, OUTLINE_OPEN)));
  return (
    <Show when={items().length}>
      <nav class="nb-margin-contents" aria-label={t().contents}>
        <details open>
          <summary>
            <i class="ti ti-list-tree" aria-hidden="true" />
            {t().contents}
          </summary>
          <Index each={rows()}>
            {(item) => (
              <Show
                when={props.onOpen}
                fallback={
                  <a href={`#${encodeURIComponent(item().id)}`} data-nested={item().level > 2 ? "" : undefined}>
                    {item().text}
                  </a>
                }
              >
                {(open) => (
                  <button
                    type="button"
                    data-nested={item().level > 2 ? "" : undefined}
                    aria-current={props.current === item().id ? "location" : undefined}
                    onClick={() => open()(item().id)}
                  >
                    {item().text}
                  </button>
                )}
              </Show>
            )}
          </Index>
          <Show when={items().length > rows().length}>
            <button type="button" onClick={() => setExpanded(true)}>
              {t().moreHeadings({ count: items().length - rows().length })}
            </button>
          </Show>
        </details>
      </nav>
    </Show>
  );
}
