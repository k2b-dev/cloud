import { Combobox, createDraft, Field, Menu, type MenuEntry, Select, useLocale, useSettingsDialog } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, on, Show } from "solid-js";
import { mailSettingsMessages } from "./mail-settings-messages";

export function useMailSettings() {
  const host = useSettingsDialog();
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  return {
    detail: <T,>(render: (close: (result?: T) => void) => JSX.Element) => host?.openDetail(render),
    discard: (dirty: () => boolean) => host?.confirmDiscard(dirty),
    confirm: (body: string, options: { title: string; confirmText: string; danger?: boolean }) =>
      host?.ask({ body, title: options.title, confirm: options.confirmText, danger: options.danger, cancel: messages().cancel }),
  };
}

type MailOption = { id: string; label: string; description?: string; icon?: string; groups?: readonly string[] };
type ChoiceProps = {
  label: string;
  description?: string;
  value: () => string | null | undefined;
  onValueChange: (value: string) => void;
  options?: readonly MailOption[];
  selectedLabel?: () => string | undefined;
  fetchData?: (query: string, signal: AbortSignal) => Promise<MailOption[]>;
  placeholder?: string;
  clearable?: boolean;
  disabled?: boolean;
  required?: boolean;
  searchable?: boolean;
  groups?: readonly { value: string; label: string }[];
};
export function MailSettingsSelect(props: ChoiceProps) {
  const [picked, setPicked] = createSignal<{ value: string; label: string }>();
  const [text, setText] = createSignal<string>();
  const current = () =>
    props.options?.find((item) => item.id === props.value())?.label ??
    (picked()?.value === props.value() ? picked()?.label : undefined) ??
    (props.clearable && !props.value() ? undefined : props.selectedLabel?.());
  const options = () => [
    ...(props.clearable ? [{ value: "", label: props.placeholder ?? "—" }] : []),
    ...(props.options ?? []).map((item) => ({
      value: item.id,
      label: item.description ? item.label + " · " + item.description : item.label,
    })),
  ];
  const choose = (value: string) => props.onValueChange(value);
  return (
    <Field label={props.label} hint={props.description} required={props.required}>
      <Show
        when={props.groups}
        fallback={
          <Show
            when={props.fetchData || props.searchable}
            fallback={
              <Select
                label={props.label}
                options={options()}
                value={props.value() ?? ""}
                onChange={choose}
                disabled={props.disabled}
                placeholder={props.placeholder}
              />
            }
          >
            <Combobox
              label={props.label}
              allowCustom={false}
              minChars={0}
              value={text() ?? current() ?? ""}
              disabled={props.disabled}
              placeholder={props.placeholder}
              load={async (query, { signal, limit }) => {
                // Opening a selection offers its alternatives. Only typing starts a filter.
                const filter = text() === undefined ? "" : query;
                const entries = props.fetchData
                  ? await props.fetchData(filter, signal)
                  : (props.options?.filter((item) => item.label.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) ?? []);
                const items = entries.map((item) => ({ value: item.id, label: item.label, meta: item.description }));
                if (props.clearable) items.unshift({ value: "", label: props.placeholder ?? "—", meta: undefined });
                return { items: items.slice(0, limit) };
              }}
              onClear={() => {
                setText(undefined);
                if (props.clearable) choose("");
              }}
              onChange={(value, item) => {
                if (item) {
                  setPicked(item);
                  setText(undefined);
                  choose(item.value);
                } else setText(value === current() ? undefined : value);
              }}
            />
          </Show>
        }
      >
        {(groups) => (
          <Menu
            name={props.label}
            items={groups().map((group) => ({
              title: group.label,
              choice: props.value() ?? "",
              onChoose: choose,
              items: (props.options ?? [])
                .filter((item) => item.groups?.includes(group.value))
                .map((item) => ({ value: item.id, label: item.label, icon: item.icon?.replace("ti ti-", "") })),
            }))}
          >
            {current() ?? props.label}
          </Menu>
        )}
      </Show>
    </Field>
  );
}

export function FolderDisplayMenu(props: { items: MenuEntry[]; children: JSX.Element }) {
  return (
    <Menu items={props.items} variant="ghost" disabled={!props.items.length}>
      {props.children}
    </Menu>
  );
}

export function ConnectionActions(props: { edit: () => void; remove: () => void; disabled: boolean }) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  return (
    <Menu
      label={messages().connectedAccountActions}
      disabled={props.disabled}
      items={[
        { label: messages().editAccount, icon: "pencil", onClick: props.edit },
        { title: messages().dangerZone, items: [{ label: messages().removeAccount, icon: "trash", danger: true, onClick: props.remove }] },
      ]}
    />
  );
}

/** A mailbox default has its own write and may fail independently of the other defaults. */
export function MailDefaultChoice(
  props: Omit<ChoiceProps, "value" | "onValueChange"> & {
    value: string;
    labelOf: (id: string) => string;
    save: (value: string) => Promise<void>;
  },
) {
  const host = useSettingsDialog();
  const draft = createDraft({ id: props.value });
  createEffect(
    on(
      () => props.value,
      (id) => {
        if (!draft.dirty()) draft.saved({ id });
      },
      { defer: true },
    ),
  );
  host?.add({
    changes: () =>
      draft.dirty() ? [props.label + " · " + props.labelOf(draft.stored().id) + " → " + props.labelOf(draft.value().id)] : [],
    discard: () => draft.saved({ id: props.value }),
    save: async () => {
      const sent = draft.value();
      await props.save(sent.id);
      draft.saved(sent);
    },
  });
  return (
    <MailSettingsSelect
      {...props}
      value={() => draft.value().id}
      selectedLabel={() => props.labelOf(draft.value().id)}
      onValueChange={(id) => draft.set("id", id)}
    />
  );
}
