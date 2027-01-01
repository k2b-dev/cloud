import { createMemo, createSignal, For, Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { Button } from "./button";
import { Check } from "./controls";
import { Popover } from "./popover";
import type { AnyLayoutColumn, TableLayout } from "./table-layout";
import { layoutWords } from "./table-layout-messages";

export type ColumnMenuProps<T> = { layout: TableLayout<T, AnyLayoutColumn<T>> };

/** Use in the list bar with the same layout as the table. The app supplies only columns the person may read. */
export function ColumnMenu<T>(props: ColumnMenuProps<T>) {
  const locale = useLocale();
  const t = () => layoutWords(locale());
  const ui = useUiMessages();
  const [open, setOpen] = createSignal(false);
  const model = createMemo(() => props.layout);
  const visible = createMemo(() =>
    model()
      .columns()
      .filter((column) => model().visible(column)),
  );
  const hiddenSort = createMemo(() =>
    model()
      .columns()
      .find((column) => column.sort?.direction && model().value().hidden?.includes(column.id)),
  );
  return (
    <>
      <Show when={model().unsaved()}>
        <span class="k2-column-warning" role="status">
          {t().unsaved}
          <Button variant="text" onClick={model().retry}>
            {ui().retry}
          </Button>
        </span>
      </Show>
      <Show when={hiddenSort()}>
        {(column) => (
          <Button
            variant="ghost"
            icon={column().sort?.direction === "descending" ? "arrow-down" : "arrow-up"}
            label={t().reveal({ name: column().title })}
            onClick={() => model().show(column().id, true)}
          >
            {t().sorted({ name: column().title })}
          </Button>
        )}
      </Show>
      <Popover
        title={t().columns}
        icon="columns-3"
        open={open()}
        onOpenChange={setOpen}
        content={
          <div class="k2-column-menu">
            <For each={model().columns()}>
              {(column) => {
                const shown = () => model().visible(column);
                // why the width leaves it out: too little room for it, or so much that it gives way to other columns
                const room = () => ((model().space() ?? 0) < (model().below(column.id) ?? Infinity) ? t().space : t().narrow);
                return (
                  <Check
                    label={
                      <>
                        {column.title}
                        <Show when={column.hideable === false || (!shown() && !model().value().hidden?.includes(column.id))}>
                          <span aria-hidden="true">{column.hideable === false ? t().always : room()}</span>
                        </Show>
                      </>
                    }
                    checked={shown()}
                    disabled={column.hideable === false || (shown() && visible().length === 1)}
                    onChange={(on) => model().show(column.id, on)}
                  />
                );
              }}
            </For>
            <Button icon="restore" variant="ghost" onClick={() => model().reset()}>
              {t().restore}
            </Button>
            <Button variant="text" onClick={() => setOpen(false)}>
              {t().done}
            </Button>
          </div>
        }
      />
    </>
  );
}
