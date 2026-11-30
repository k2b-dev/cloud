import { dates } from "@k2b/stdlib";
import { Button, IconButton, Kbd, useLocale } from "@k2b/ui";
import { Show } from "solid-js";
import { notebookWorkspaceMessages } from "../../messages";
import { NoteSymbolGlyph } from "../look/NoteLook";
import type { GraphNote } from "./model";

/** Status and touch selection are the same interaction in all graph displays. */
export default function GraphFeedback(props: {
  statusNote: GraphNote | undefined;
  selected: GraphNote | undefined;
  currentId: string | null;
  keyboard: boolean;
  idleText: string;
  now: string;
  pointerHints: string;
  areaKeys?: boolean;
  onOpen: (id: string) => void;
  onClearSelection: () => void;
  onCentre?: (id: string) => void;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const areaName = (note: GraphNote) => (note.area.index === 0 ? t().graphTopLevel : note.area.title || t().untitled);
  return (
    <>
      <div class="notebook-graph__status" aria-hidden="true">
        <Show when={props.statusNote} fallback={<span class="notebook-graph__status-text">{props.idleText}</span>}>
          {(note) => (
            <>
              <span class="notebook-graph__dot" data-slot={note().area.slot} />
              <strong>
                <Show when={note().icon}>
                  <span class="nb-graph-symbol" aria-hidden="true">
                    <NoteSymbolGlyph icon={note().icon} />
                  </span>
                </Show>
                {note().title || t().untitled}
              </strong>
              <span class="notebook-graph__status-text">
                {areaName(note())} · {t().graphLinkCounts({ out: note().out.size, incoming: note().in.size })} · {t().graphChanged}{" "}
                {dates.formatDateTimeRelative(note().updatedAt, { base: props.now, locale: locale() })}
              </span>
            </>
          )}
        </Show>
        <Show
          when={props.keyboard}
          fallback={
            <>
              <span class="notebook-graph__hints" data-input="pointer">
                {props.pointerHints}
              </span>
              <span class="notebook-graph__hints" data-input="touch">
                {t().graphTouchHints}
              </span>
            </>
          }
        >
          <span class="notebook-graph__hints" data-input="keys">
            <Kbd keys="arrowleft" />
            <Kbd keys="arrowup" />
            <Kbd keys="arrowdown" />
            <Kbd keys="arrowright" /> {t().graphKeyMove} · <Kbd keys="enter" /> {t().graphKeyOpen} · <Kbd keys="home" />{" "}
            {t().graphKeyCurrent} ·{" "}
            <Show when={props.onCentre}>
              <Kbd keys="space" /> {t().graphKeyCenter} ·{" "}
            </Show>{" "}
            <Show when={props.areaKeys}>
              <Kbd keys="pageup" />
              <Kbd keys="pagedown" /> {t().graphKeyArea} ·{" "}
            </Show>
            <Kbd keys="escape" /> {t().graphKeyReset}
          </span>
        </Show>
      </div>
      <Show when={props.selected}>
        {(note) => (
          <div class="notebook-graph__selection" role="region" aria-label={t().graphSelected}>
            <span class="notebook-graph__dot" data-slot={note().area.slot} />
            <div class="notebook-graph__selection-text">
              <strong>
                <Show when={note().icon}>
                  <span class="nb-graph-symbol" aria-hidden="true">
                    <NoteSymbolGlyph icon={note().icon} />
                  </span>
                </Show>
                {note().title || t().untitled}
              </strong>
              <small>
                {areaName(note())} · <i class="ti ti-arrow-up-right" aria-hidden="true" />
                <span class="sr-only">{t().graphLinksTo}</span> {note().out.size} <i class="ti ti-arrow-down-left" aria-hidden="true" />
                <span class="sr-only">{t().graphLinkedFrom}</span> {note().in.size}
              </small>
            </div>
            <Show when={props.onCentre && note().id !== props.currentId}>
              <IconButton label={t().graphMoveToCenter} size="sm" onClick={() => props.onCentre?.(note().id)}>
                <i class="ti ti-focus-2" aria-hidden="true" />
              </IconButton>
            </Show>
            <Button variant="primary" size="sm" onClick={() => props.onOpen(note().id)}>
              {t().graphOpen}
            </Button>
            <IconButton label={t().graphClearSelection} size="sm" onClick={() => props.onClearSelection()}>
              <i class="ti ti-x" aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </Show>
    </>
  );
}
