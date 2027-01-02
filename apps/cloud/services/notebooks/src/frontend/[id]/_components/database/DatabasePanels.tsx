import type { ValueKind } from "@k2b/editor/values";
import type { DateContext } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Canvas, DatePicker, Field, Input, Popover } from "@k2b/ui/v2";
import { createEffect, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import { databaseMessages } from "../../../../lib/database-messages";
import { KIND_ICONS, type NoteProperty, PROPERTY_NAME_MAX, propertyName, samePropertyName } from "../../../../lib/note-properties";
import { propertyMessages } from "../../../../lib/property-messages";
import { notePropertyMessages } from "../head/property-messages";
import { PropertyChoice, PropertyKinds } from "../head/property-parts.port";
import { readErrorMessage } from "../settings/utils";
import type { DatabasePanel, NoteDatabase } from "./note-database";

const WIDTHS = { help: 340, add: 322, column: 260, row: 220, date: 264 } as const;

/** What opens beside a button or a cell of the database. Its rows and cells are markup (`note-database.ts`). */
export function DatabasePanels(props: { database: NoteDatabase; notebookId: string; dateConfig: DateContext }) {
  const locale = useLocale();
  const t = () => databaseMessages.resolve([locale()]).t;
  const words = () => notePropertyMessages.resolve([locale()]).t;
  const kindNames = () => propertyMessages.resolve([locale()]).t;
  /** The last panel stays while it closes. */
  const [shown, setShown] = createSignal<DatabasePanel>();
  const [open, setOpen] = createSignal(false);
  /** What a panel still has to save when a press beside it closes it. */
  let closing: (() => void) | undefined;
  /** What the press that is going on has closed: the same press does not open it again. */
  let justClosed: HTMLElement | undefined;
  createEffect(
    on(props.database.panel, (panel) => {
      if (!panel) return void setOpen(false);
      if (panel.element === justClosed) return props.database.close();
      closing = undefined;
      setShown(panel);
      queueMicrotask(() => setOpen(true));
    }),
  );
  const close = (save = true) => {
    const last = closing;
    closing = undefined;
    setOpen(false);
    props.database.close();
    if (save) last?.();
    requestAnimationFrame(() => props.database.refocus());
  };
  /** Another panel, or a field, after this one has given the focus back. */
  const afterwards = (next: () => void) => {
    close(false);
    requestAnimationFrame(() => requestAnimationFrame(next));
  };

  const Add = (panel: { at: number }) => {
    const [fresh, setFresh] = createSignal(props.database.free.length === 0);
    const [name, setName] = createSignal("");
    const [error, setError] = createSignal<string>();
    const add = (property: NoteProperty) => {
      close();
      props.database.insertColumn(property, panel.at);
    };
    const creating = mutation.create<NoteProperty, { name: string; kind: ValueKind }>({
      mutation: async (json, { abortSignal }) => {
        const response = await apiClient[":id"].properties
          .$post({ param: { id: props.notebookId }, json }, { init: { signal: abortSignal } })
          .catch(() => {
            throw new Error(`${words().createFailed} ${words().tryAgain}`);
          });
        if (!response.ok) throw new Error(await readErrorMessage(response, words().createFailed));
        return response.json();
      },
      onSuccess: add,
      onError: (failed) => setError(failed.message),
    });
    const taken = (given: string) => props.database.allProperties.some((other) => samePropertyName(other.name, given));
    const create = (kind: ValueKind) => {
      let given = propertyName(name());
      if (name().trim() && !given) return void setError(words().nameInvalid({ count: PROPERTY_NAME_MAX }));
      if (given && taken(given)) return void setError(words().nameTaken({ name: given }));
      // A property without a name is called after its kind.
      for (let count = 1; !given; count++) {
        const free = count === 1 ? kindNames()[kind] : `${kindNames()[kind]} ${count}`;
        if (!taken(free)) given = free;
      }
      void creating.mutate({ name: given, kind });
    };
    return (
      <div class="nb-prop-panel">
        <Show
          when={fresh()}
          fallback={
            <div>
              <div class="nb-prop-choices">
                <For each={props.database.free}>
                  {(property) => (
                    <PropertyChoice icon={KIND_ICONS[property.kind]} onClick={() => add(property)}>
                      {property.name}
                    </PropertyChoice>
                  )}
                </For>
              </div>
              <PropertyChoice icon="plus" onClick={() => setFresh(true)}>
                {words().newProperty}
              </PropertyChoice>
            </div>
          }
        >
          <Field label={words().name} error={error()}>
            <Input
              value={name()}
              ref={(input) => queueMicrotask(() => input.focus())}
              onInput={(next) => {
                setName(next);
                setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isComposingKey(event)) return;
                event.preventDefault();
                create("text");
              }}
            />
          </Field>
          <PropertyKinds busy={creating.loading()} onPick={create} />
          <p>{words().everyNote}</p>
        </Show>
      </div>
    );
  };

  const Column = (panel: { column: NoteProperty }) => {
    const { column } = panel;
    const at = props.database.indexOfColumn(column.key);
    const run = (change: () => void) => () => {
      close();
      change();
    };
    return (
      <div class="nb-prop-panel">
        <div>
          <PropertyChoice icon="column-insert-left" onClick={() => afterwards(() => props.database.addColumnAt(at))}>
            {t().insertLeft}
          </PropertyChoice>
          <PropertyChoice icon="column-insert-right" onClick={() => afterwards(() => props.database.addColumnAt(at + 1))}>
            {t().insertRight}
          </PropertyChoice>
          <Show when={at > 0}>
            <PropertyChoice icon="arrow-left" onClick={run(() => props.database.moveColumn(column.key, -1))}>
              {t().moveLeft}
            </PropertyChoice>
          </Show>
          <Show when={at < props.database.columnCount - 1}>
            <PropertyChoice icon="arrow-right" onClick={run(() => props.database.moveColumn(column.key, 1))}>
              {t().moveRight}
            </PropertyChoice>
          </Show>
          <PropertyChoice icon="x" onClick={run(() => props.database.removeColumn(column))}>
            {t().removeColumn}
          </PropertyChoice>
        </div>
      </div>
    );
  };

  const DateValue = (panel: { panel: Extract<DatabasePanel, { kind: "date" }> }) => {
    const { panel: cell } = panel;
    const [typed, setTyped] = createSignal(cell.value);
    const put = (written: string) => {
      close(false);
      props.database.pickDate(cell, written);
    };
    const save = () => {
      if (typed() !== cell.value) props.database.pickDate(cell, props.database.dateWritten(typed()));
    };
    closing = save;
    onCleanup(() => {
      if (closing === save) closing = undefined;
    });
    return (
      <div class="nb-prop-panel">
        <Field hint={words().dateExample}>
          <Input
            label={cell.column.name}
            value={typed()}
            ref={(input) => queueMicrotask(() => input.select())}
            onInput={setTyped}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return;
              if (event.key === "Escape") closing = undefined;
              if (event.key !== "Enter") return;
              event.preventDefault();
              close();
            }}
          />
        </Field>
        <DatePicker
          label={cell.column.name}
          value={cell.day}
          timeZone={props.dateConfig.timeZone}
          onPick={put}
          onClear={cell.value ? () => put("") : undefined}
        />
      </div>
    );
  };

  const label = () => {
    const panel = shown();
    if (panel?.kind === "help") return t().help;
    if (panel?.kind === "column") return t().column({ name: panel.column.name });
    if (panel?.kind === "date") return panel.column.name;
    if (panel?.kind === "row") return t().row({ name: props.database.titleOf(panel.note) });
    return t().newColumn;
  };
  const of = <Kind extends DatabasePanel["kind"]>(kind: Kind) => {
    const panel = shown();
    return panel?.kind === kind ? (panel as Extract<DatabasePanel, { kind: Kind }>) : undefined;
  };
  return (
    <Show when={shown()}>
      {(now) => (
        <Popover
          trigger={now().element}
          label={label()}
          width={WIDTHS[now().kind]}
          open={open()}
          onOpenChange={(next) => {
            // It opens only through the table, which knows what was pressed.
            if (next) return;
            justClosed = now().element;
            setTimeout(() => {
              justClosed = undefined;
            });
            close();
          }}
          content={
            <Canvas label={label()}>
              <Switch>
                <Match when={of("help")}>
                  <div class="nb-prop-panel">
                    <p>{t().helpRows}</p>
                    <p>{t().helpColumns}</p>
                  </div>
                </Match>
                <Match when={of("add")} keyed>
                  {(panel) => <Add at={panel.at} />}
                </Match>
                <Match when={of("column")} keyed>
                  {(panel) => <Column column={panel.column} />}
                </Match>
                <Match when={of("date")} keyed>
                  {(panel) => <DateValue panel={panel} />}
                </Match>
                <Match when={of("row")} keyed>
                  {(panel) => (
                    <div class="nb-prop-panel">
                      <div>
                        <PropertyChoice icon="arrow-right" onClick={() => afterwards(() => props.database.openNote(panel.note))}>
                          {t().open}
                        </PropertyChoice>
                        <Show when={!props.database.isLocked(panel.note)}>
                          <PropertyChoice icon="pencil" onClick={() => afterwards(() => props.database.rename(panel.note))}>
                            {t().rename}
                          </PropertyChoice>
                        </Show>
                      </div>
                    </div>
                  )}
                </Match>
              </Switch>
            </Canvas>
          }
        />
      )}
    </Show>
  );
}
