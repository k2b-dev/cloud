import type { EditorView } from "@codemirror/view";
import { query } from "@k2b/stdlib/solid";
import { Placeholder, useLocale } from "@k2b/ui";
import { type Accessor, createEffect, createSignal, For, on, Show } from "solid-js";
import type { PageTemplateSummary } from "@/lib/page-templates";
import { notebookWorkspaceMessages } from "../../messages";
import { TemplateRow } from "./editor-controls";
import { applyPageTemplateById, loadPageTemplates, pickPageTemplate } from "./page-templates";

/** Rows the offer shows; the rest are one search away. */
export const EMPTY_NOTE_TEMPLATE_ROWS = 4;

type Place = { top: number; left: number; width: number };

/** A template's sign as v2 takes it: `ti ti-template` → `template`. */
const templateIcon = (icon: string) =>
  icon
    .split(" ")
    .find((part) => part.startsWith("ti-"))
    ?.slice(3) ?? "template";

/**
 * Below the title of a note that holds nothing else, a quiet list of templates to start from. It lies over the empty
 * page instead of in the text, so the note keeps its layout, and it leaves as soon as the note has a body.
 */
export function EmptyNoteTemplates(props: {
  view: Accessor<EditorView | undefined>;
  host: () => HTMLElement | undefined;
  notebookId: string;
  /** The templates, where they came with the note. */
  initial?: PageTemplateSummary[] | null;
  /** The offer shows before the note can be written in, and does nothing until then. */
  inert?: boolean;
  /** Changes whenever the editor's text or geometry does, so the offer follows the note's last line. */
  layout: Accessor<number>;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const templates = query.create({
    source: () => props.notebookId,
    ...(props.initial ? { initial: { source: props.notebookId, data: props.initial } } : {}),
    load: (notebookId, { abortSignal }) => loadPageTemplates(notebookId, abortSignal),
  });
  const [place, setPlace] = createSignal<Place | null>(null);
  const [applying, setApplying] = createSignal<string | null>(null);

  createEffect(
    on([props.layout, props.view], ([, view]) => {
      const host = props.host();
      if (!view || !host) return;
      view.requestMeasure({
        read: () => {
          // Below the last line: the empty line after the title of a new note holds the caret, never covered.
          const line = view.domAtPos(view.state.doc.line(view.state.doc.lines).from).node;
          const element = (line instanceof Element ? line : line.parentElement)?.closest<HTMLElement>(".cm-line");
          if (!element) return null;
          const lineBox = element.getBoundingClientRect();
          const hostBox = host.getBoundingClientRect();
          return { top: lineBox.bottom - hostBox.top, left: lineBox.left - hostBox.left, width: lineBox.width };
        },
        write: (measured) => setPlace(measured),
      });
    }),
  );

  const apply = async (template: PageTemplateSummary) => {
    const view = props.view();
    if (!view || applying()) return;
    setApplying(template.id);
    try {
      await applyPageTemplateById(view, props.notebookId, template, locale());
    } finally {
      setApplying(null);
    }
  };
  const pickMore = async () => {
    const template = await pickPageTemplate(props.notebookId, locale());
    if (template) await apply(template);
  };

  return (
    <Show when={place()}>
      {(at) => (
        // The offer is not part of the text: a press here must not move the caret to the end of the note.
        <section
          class="notebook-start-templates"
          style={{ top: `${at().top}px`, left: `${at().left}px`, width: `${at().width}px` }}
          aria-label={t().startWithTemplate}
          onMouseDown={(event) => event.stopPropagation()}
          inert={props.inert}
          data-notebook-empty-templates
        >
          <p class="notebook-start-templates__label">{t().startWithTemplate}</p>
          <Show
            when={templates.data()}
            fallback={
              <Show
                when={templates.error()}
                fallback={<Placeholder state="loading" variant="inline" align="left" title={t().loadingTemplates} />}
              >
                {/* the offer hangs on the text's left edge, so its failed line stands there too */}
                <Placeholder
                  state="error"
                  variant="inline"
                  align="left"
                  description={t().failedLoadTemplates}
                  inlineAction={{ label: t().retry, onClick: () => void templates.refresh() }}
                />
              </Show>
            }
          >
            {(list) => (
              <ul class="notebook-start-templates__list">
                <For each={list().slice(0, EMPTY_NOTE_TEMPLATE_ROWS)}>
                  {(template) => (
                    <li>
                      <TemplateRow
                        icon={templateIcon(template.icon)}
                        label={template.name}
                        disabled={applying() !== null && applying() !== template.id}
                        busy={applying() === template.id}
                        onClick={() => void apply(template)}
                      />
                    </li>
                  )}
                </For>
                <Show when={list().length > EMPTY_NOTE_TEMPLATE_ROWS}>
                  <li>
                    <TemplateRow icon="search" label={t().moreTemplates} disabled={applying() !== null} onClick={() => void pickMore()} />
                  </li>
                </Show>
              </ul>
            )}
          </Show>
        </section>
      )}
    </Show>
  );
}
