import { useLocale } from "@k2b/ui";
import { Canvas, Popover } from "@k2b/ui/v2";
import { type Accessor, createSignal, For, Show } from "solid-js";
import { notebookWorkspaceMessages } from "../../messages";
import type { HeadHeading } from "./note-head";

export type ContentsButtonProps = {
  headings: Accessor<readonly HeadHeading[]>;
  current?: Accessor<string | null>;
  onOpen: (id: string) => void;
};

/** The contents in the bar at the bottom, where the page is too narrow to have them beside the text. */
export function ContentsButton(props: ContentsButtonProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal(false);
  return (
    <span class="nb-bar-contents">
      <Popover
        icon="list-tree"
        label={t().contents}
        open={open()}
        onOpenChange={setOpen}
        content={
          <Canvas label={t().contents}>
            <Show when={props.headings().length > 0} fallback={<p class="nb-panel-empty">{t().noHeadings}</p>}>
              <ul class="nb-panel nb-panel-contents">
                <For each={props.headings()}>
                  {(heading) => (
                    <li data-depth={heading.depth}>
                      <button
                        type="button"
                        aria-current={props.current?.() === heading.id ? "location" : undefined}
                        onClick={() => {
                          setOpen(false);
                          // The panel gives the focus back to its button first; the heading comes after it.
                          requestAnimationFrame(() => props.onOpen(heading.id));
                        }}
                      >
                        <span class="nb-nm">{heading.text || t().untitled}</span>
                        <Show when={heading.changed}>
                          <span class="nb-dot" title={t().changedSinceYesterday} />
                          <span class="nb-sr">{` · ${t().changedSinceYesterday}`}</span>
                        </Show>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Canvas>
        }
      />
    </span>
  );
}
