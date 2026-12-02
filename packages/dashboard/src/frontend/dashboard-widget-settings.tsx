import { WIDGET_SETTING_TEXT_MAX_LENGTH, type WidgetSettingField } from "@k2b/cloud/contracts";
import { Button, Check, Choice, Dialog, Field, Input, Select, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import {
  DASHBOARD_MAX_TITLE_LENGTH,
  type DashboardCatalogWidget,
  type DashboardEntrySettings,
  type DashboardEntrySettingValue,
  fitEntrySettings,
} from "../shared";
import { type DashboardMessages, dashboardMessages } from "./messages";

/** A choice with at most this many options shows them all; more open as a list. */
const VISIBLE_MAX_OPTIONS = 3;

/** One declared setting as the control of its kind. `value` is what the person set, or `undefined` for "not set". */
const SettingField = (props: {
  name: string;
  field: WidgetSettingField;
  appId: string;
  value: DashboardEntrySettingValue | undefined;
  onChange: (value: DashboardEntrySettingValue | undefined) => void;
  t: DashboardMessages;
}) => {
  const field = props.field;
  const text = () => (typeof props.value === "string" ? props.value : undefined);
  switch (field.kind) {
    case "choice": {
      // Without a choice of the person the widget uses its default, so the control shows it.
      const chosen = () => text() ?? field.default ?? "";
      const options = field.options.map((option) => ({ value: option.value, label: option.label }));
      return field.options.length > VISIBLE_MAX_OPTIONS ? (
        <Field label={field.label}>
          <Select value={chosen()} onChange={(value) => props.onChange(value)} options={options} />
        </Field>
      ) : (
        <Choice name={props.name} label={field.label} value={chosen()} onChange={(value) => props.onChange(value)} options={options} />
      );
    }
    case "toggle":
      return (
        <Check
          switch
          label={field.label}
          checked={typeof props.value === "boolean" ? props.value : (field.default ?? false)}
          onChange={(checked) => props.onChange(checked)}
        />
      );
    case "text":
      return (
        <Field label={field.label}>
          <Input
            value={text() ?? field.default ?? ""}
            placeholder={field.placeholder}
            maxLength={field.maxLength ?? WIDGET_SETTING_TEXT_MAX_LENGTH}
            onInput={(value) => props.onChange(value)}
          />
        </Field>
      );
    case "resource": {
      const chosen = (): { type: string; id: string; title?: string } | undefined =>
        typeof props.value === "object" ? props.value : field.default === undefined ? undefined : { type: field.type, id: field.default };
      const choose = async () => {
        // the picker loads when a person chooses: it brings the search of every app, which the start page never needs
        const { openCloudResourcePicker } = await import("@k2b/cloud/browser/resource-picker");
        const item = await openCloudResourcePicker({
          title: field.label,
          initialAppId: props.appId,
          resourceType: field.type,
          requireReader: true,
        });
        // The title is only what this dialog shows; the widget gets the reference and authorizes it on every call.
        if (item?.ref.type === field.type) {
          const title = item.title.trim().slice(0, DASHBOARD_MAX_TITLE_LENGTH);
          props.onChange({ type: item.ref.type, id: item.ref.id, ...(title ? { title } : {}) });
        }
      };
      return (
        <Field
          label={field.label}
          action={chosen() ? { label: props.t.resourceClear({ label: field.label }), onClick: () => props.onChange(undefined) } : undefined}
        >
          <Input
            value={chosen() ? (chosen()?.title ?? props.t.resourceChosen) : ""}
            placeholder={props.t.resourceNone}
            disabled
            end={
              <Button variant="ghost" onClick={() => void choose()}>
                {chosen() ? props.t.resourceChange : props.t.resourceChoose}
              </Button>
            }
          />
        </Field>
      );
    }
  }
};

/**
 * The settings of one widget on the board, in a form built from what the widget declares. "Übernehmen" hands the
 * values the person set to `onApply`, without the settings they left unset; nothing is saved here: the board saves
 * with Done.
 */
export function WidgetSettingsDialog(props: {
  /** The entry whose settings are open, or none. */
  open: { widget: DashboardCatalogWidget; name: string; settings: DashboardEntrySettings | undefined } | undefined;
  onClose: () => void;
  onApply: (settings: DashboardEntrySettings) => void;
}) {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const [draft, setDraft] = createSignal<DashboardEntrySettings>({});
  createEffect(
    on(
      () => props.open,
      (open) => setDraft({ ...open?.settings }),
    ),
  );
  const set = (name: string, value: DashboardEntrySettingValue | undefined) =>
    setDraft(({ [name]: _previous, ...rest }) => (value === undefined ? rest : { ...rest, [name]: value }));
  const apply = () => {
    const open = props.open;
    if (open) props.onApply(fitEntrySettings(open.widget.settings ?? {}, draft()));
  };
  return (
    <Dialog
      title={props.open ? t().customizeTitle({ name: props.open.name }) : ""}
      open={props.open !== undefined}
      onOpenChange={(open) => !open && props.onClose()}
      foot={
        <>
          <Button variant="ghost" icon="arrow-back-up" onClick={() => setDraft({})}>
            {t().reset}
          </Button>
          <Button closes>{t().cancel}</Button>
          <Button variant="primary" onClick={apply}>
            {t().apply}
          </Button>
        </>
      }
    >
      <Show when={props.open}>
        {(open) => (
          <For each={Object.entries(open().widget.settings ?? {})}>
            {([name, field]) => (
              <SettingField
                name={name}
                field={field}
                appId={open().widget.appId}
                value={draft()[name]}
                onChange={(value) => set(name, value)}
                t={t()}
              />
            )}
          </For>
        )}
      </Show>
    </Dialog>
  );
}
