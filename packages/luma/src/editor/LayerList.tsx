import { Button, Icon, List, Row } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { drag } from "./drag";
import { iconOf } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** A tint of black or white is not seen in one of the two themes, so these marks keep the quiet color of the list. */
const plainColors = ["#09090b", "#ffffff"];

/** Every mark in one list. What stands above in the list is drawn above on the photo. */
export const LayerList = () => {
  const t = useMessages();
  const { marking, session, view } = useModel();
  const marks = () => session.state().marks;
  const ids = createMemo(
    () =>
      marks()
        .map(({ id }) => id)
        .reverse(),
    undefined,
    {
      equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
    },
  );
  /** A row that a person drags by its grip: from where, how far, and to which place. */
  const [dragged, setDragged] = createSignal<{ from: number; to: number; way: number; height: number }>();
  let list!: HTMLDivElement;
  const rows = () => [...list.querySelectorAll<HTMLElement>(".k2-row")];
  const rowOf = (id: number) => rows()[ids().indexOf(id)];
  const focus = (index: number) => rows()[index]?.querySelector("button")?.focus();

  // A mark that a person chose on the photo is in sight. Only the list scrolls, never the page of the caller.
  createEffect(
    on(
      () => marking.selected()?.id,
      (id) => {
        const row = id === undefined ? undefined : rowOf(id)?.getBoundingClientRect();
        if (!row) return;
        const { top, bottom } = list.getBoundingClientRect();
        if (row.top < top) list.scrollTop += row.top - top;
        else if (row.bottom > bottom) list.scrollTop += row.bottom - bottom;
      },
    ),
  );

  const sorting = (id: number) =>
    drag(() => {
      const from = ids().indexOf(id);
      const height = rowOf(id)?.offsetHeight ?? 1;
      const start = list.scrollTop;
      return {
        move: (_, dy) => {
          const { top, bottom } = list.getBoundingClientRect();
          const row = rowOf(id)?.getBoundingClientRect();
          if (row && row.top < top) list.scrollTop -= 8;
          else if (row && row.bottom > bottom) list.scrollTop += 8;
          const way = Math.max(-from * height, Math.min((ids().length - 1 - from) * height, dy + list.scrollTop - start));
          setDragged({ from, to: from + Math.round(way / height), way, height });
        },
        end: () => {
          const to = dragged()?.to;
          setDragged(undefined);
          if (to !== undefined && to !== from) marking.drop(id, to);
        },
        cancel: () => setDragged(undefined),
      };
    });
  // The rows between the old and the new place make room.
  createEffect(() => {
    const now = dragged();
    for (const [index, { style }] of rows().entries()) {
      const isBelow = now && index > now.from && index <= now.to;
      const isAbove = now && index < now.from && index >= now.to;
      const way = !now ? 0 : index === now.from ? now.way : isBelow ? -now.height : isAbove ? now.height : 0;
      style.transform = way ? `translateY(${way}px)` : "";
      style.zIndex = now?.from === index ? "1" : "";
    }
  });

  const removeRow = (id: number) => {
    const index = ids().indexOf(id);
    marking.remove(id);
    // The keyboard goes on at the same place of the list.
    if (ids().length) focus(Math.min(index, ids().length - 1));
    else list.closest<HTMLElement>(".luma-editor")?.focus({ preventScroll: true });
  };
  const keys = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>(".k2-row");
    const index = row ? rows().indexOf(row) : -1;
    const id = ids()[index];
    if (id === undefined) return;
    const { key, altKey } = event;
    if (altKey && (key === "ArrowUp" || key === "ArrowDown")) {
      marking.raise(id, key === "ArrowUp" ? 1 : -1);
      focus(ids().indexOf(id));
    } else if (altKey) return;
    else if (key === "Delete" || key === "Backspace") removeRow(id);
    else {
      const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: ids().length - 1 }[key];
      if (next === undefined) return;
      focus(Math.max(0, Math.min(next, ids().length - 1)));
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const Head = () => (
    <div class="luma-head luma-layers-head">
      <h3>
        {t().layers} {marks().length}
      </h3>
      <Show when={marks().length > 1}>
        <Button
          icon="arrow-up"
          variant="ghost"
          label={t().moveUp}
          disabled={!marking.selected() || ids()[0] === marking.selected()?.id}
          onClick={() => marking.raise(marking.selected()?.id ?? 0, 1)}
        />
        <Button
          icon="arrow-down"
          variant="ghost"
          label={t().moveDown}
          disabled={!marking.selected() || ids().at(-1) === marking.selected()?.id}
          onClick={() => marking.raise(marking.selected()?.id ?? 0, -1)}
        />
      </Show>
      <Button danger={false /* undo brings them back */} variant="ghost" onClick={marking.clear}>
        {t().removeAll}
      </Button>
    </div>
  );
  return (
    <section class="luma-layers">
      <Show when={!view.narrow() && marks().length}>
        <Head />
      </Show>
      <div ref={list} class="luma-layers-list" role="group" aria-label={t().layers} onKeyDown={keys}>
        <Show when={marks().length} fallback={<span class="luma-hint">{view.narrow() ? marking.hint() : t().noMarks}</span>}>
          <List flush cut>
            <For each={ids()}>
              {(id) => (
                <Show when={marks().find((mark) => mark.id === id)}>
                  {(mark) => {
                    const name = () => marking.nameOf(mark());
                    const color = () => {
                      const now = mark();
                      return now.color ?? (now.tool === "shape" ? now.fill : null) ?? "";
                    };
                    return (
                      <Row
                        lines={[name()]}
                        meta={mark().hidden ? t().hidden : undefined}
                        mark={{ icon: iconOf(mark()), color: plainColors.includes(color()) ? undefined : color() }}
                        select={{ selected: marking.selected()?.id === id, mode: "tint" }}
                        onOpen={() => marking.hold(id)}
                        end={
                          <>
                            <Show when={!view.narrow() && ids().length > 1}>
                              <span class="luma-grip" aria-hidden="true" onPointerDown={sorting(id)}>
                                <Icon name="grip-vertical" />
                              </span>
                            </Show>
                            <Button
                              icon={mark().hidden ? "eye-off" : "eye"}
                              variant="ghost"
                              label={mark().hidden ? t().show({ name: name() }) : t().hide({ name: name() })}
                              onClick={() => marking.toggleHidden(id)}
                            />
                            <Button
                              danger={false /* undo brings it back */}
                              icon="trash"
                              variant="ghost"
                              label={t().remove({ name: name() })}
                              onClick={() => removeRow(id)}
                            />
                          </>
                        }
                      />
                    );
                  }}
                </Show>
              )}
            </For>
          </List>
          <Show when={view.narrow()}>
            <Head />
          </Show>
        </Show>
      </div>
    </section>
  );
};
