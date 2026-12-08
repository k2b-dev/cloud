import { type DateContext, instantToZonedInput, zonedDateTimeToInstant } from "@k2b/stdlib";
import { Button, Check, Choice, DateInput, DateTimeInput, Field, Input, Lookup, Select, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, Index, type JSX, Match, onMount, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import { resolvePublicMessages } from "../../public/messages";
import { fetchRecordLookup } from "../records/record-lookup";
import { FieldInput, type FrontendField, type UserInputEntry } from "./form-fields";
import { formFieldError } from "./form-input-validation";
import type { InlineCreateDraft, InlineCreateState } from "./form-submit-payload";
import { gridsFormMessages } from "./messages";
import { displayNumberInput, normalizeNumberInput } from "./number-input";
import { ObjectListInput } from "./ObjectListInput";
import PrincipalInput from "./PrincipalInput";
import { PublicFieldRows } from "./public-form-field-rows";
import { PublicFieldControl, PublicFieldDeed, PublicFieldUnit, PublicFormLine, PublicInlineRecord } from "./public-form-parts";
import ResourceInput from "./ResourceInput";

type Props = {
  field: Pick<FrontendField, "id" | "name" | "type" | "config" | "required">;
  entry: UserInputEntry;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
  validate?: boolean;
  relationLabels?: Record<string, string>;
  onRelationLabels?: (labels: Record<string, string>) => void;
  relationLookupUrl?: string;
  dateConfig?: DateContext;
  inlineCreates?: () => InlineCreateState;
  onInlineCreatesChange?: (fieldId: string, drafts: InlineCreateDraft[]) => void;
  inlineTargetFields?: Record<string, FrontendField[]>;
};

const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
/** A number as its canonical text ("12.5"), whatever shape the stored value has. */
const numberText = (value: unknown) =>
  value === null || value === undefined
    ? ""
    : typeof value === "object" && "amount" in value
      ? String((value as { amount?: unknown }).amount ?? "")
      : String(value);
const compact = (canonical: string) =>
  canonical.replace(/^([+-]?\d+)\.(\d+)$/, (_match, integer: string, fraction: string) => {
    const significant = fraction.replace(/0+$/, "");
    return significant ? `${integer}.${significant}` : integer;
  });

/**
 * One field of the public form on v2 controls (mockup `p-pubform`, #4626): text, multi-line text, numbers without a
 * prefix (the unit stands quiet at the end of its input), a date with its calendar inside the field (and a time
 * beside it where the field keeps one), a choice, several choices, a box, and a linked record looked up through the
 * form's own address, with a record created along with the form. Optional questions say "optional"; the error
 * stands at the field in one sentence. Values keep the shapes of the shared form renderer (`form-fields.tsx`), so
 * validation and the sent payload stay the same.
 */
export function PublicFormField(props: Props): JSX.Element {
  const locale = useLocale();
  const t = () => gridsFormMessages.resolve([locale()]).t;
  const p = () => resolvePublicMessages(locale()).t;
  const label = () => props.entry.label || props.field.name;
  const required = () => Boolean(props.entry.required || props.field.required);
  const hint = () => props.entry.helpText || undefined;
  const config = () => props.field.config as Record<string, unknown>;
  const zone = () => props.dateConfig?.timeZone ?? "UTC";

  // the control is made inside its Field, so it takes the Field's ids (label, hint, error) from its context
  const field = (control: () => JSX.Element, extra: { optional?: string; name?: string; innerError?: boolean } = {}) => (
    <Field
      label={label()}
      labelText={label()}
      name={extra.name}
      hint={hint()}
      error={extra.innerError ? undefined : props.error}
      required={required()}
      optional={required() ? extra.optional : [p().optional, extra.optional].filter(Boolean).join(" · ")}
    >
      <PublicFieldControl fieldId={props.field.id}>{control()}</PublicFieldControl>
    </Field>
  );
  // Rich controls keep their own error ids; Field owns their public question and optional marker.
  // Their stylesheet is loaded through v1Islands until v2 equivalents exist.
  const legacyInput = () =>
    field(
      () => (
        <FieldInput
          compact
          field={props.field}
          entry={props.entry}
          value={props.value}
          onChange={props.onChange}
          error={() => props.error}
          validate={props.validate}
          dateConfig={props.dateConfig}
        />
      ),
      { innerError: true },
    );

  switch (props.field.type) {
    case "longtext":
      // k2b-ui gap: preserve the Markdown editor, including its toolbar and keyboard behavior.
      if (config().markdown) return legacyInput();
      return field(() => <Input multiline rows={3} value={text(props.value)} onInput={(value) => props.onChange(value)} />, {
        name: props.field.id,
      });
    case "json":
      return field(
        () => <Input multiline rows={6} spellcheck={false} value={text(props.value)} onInput={(value) => props.onChange(value)} />,
        {
          name: props.field.id,
        },
      );
    case "number": {
      // the person's own text stays while they type; the form keeps the canonical number ("12.5" for "12,5")
      const unit = () => (typeof config().unit === "string" && config().unit ? String(config().unit) : undefined);
      const currency = () => unit() && Intl.supportedValuesOf("currency").includes(unit()!);
      const suffix = () =>
        currency()
          ? new Intl.NumberFormat(locale(), { style: "currency", currency: unit(), currencyDisplay: "narrowSymbol" })
              .formatToParts(0)
              .find((part) => part.type === "currency")?.value
          : unit();
      const [draft, setDraft] = createSignal(
        displayNumberInput(currency() ? numberText(props.value) : compact(numberText(props.value)), locale()),
      );
      return field(
        () => (
          <Input
            inputMode={config().decimalPlaces === 0 ? "numeric" : "decimal"}
            align={currency() ? "end" : undefined}
            end={suffix() ? <PublicFieldUnit>{suffix()}</PublicFieldUnit> : undefined}
            value={draft()}
            onInput={(value) => {
              setDraft(value);
              props.onChange(normalizeNumberInput(value, locale()));
            }}
          />
        ),
        { name: props.field.id },
      );
    }
    case "percent": {
      const fraction = () => config().range === "fraction";
      const [draft, setDraft] = createSignal(typeof props.value === "number" ? displayNumberInput(String(props.value), locale()) : "");
      return field(
        () => (
          <Input
            inputMode="decimal"
            value={draft()}
            onInput={(value) => {
              setDraft(value);
              const canonical = normalizeNumberInput(value.trim(), locale());
              // a number the person typed is a number; anything else stays text, so the check names the mistake
              props.onChange(canonical === "" ? null : /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(canonical) ? Number(canonical) : canonical);
            }}
          />
        ),
        { optional: fraction() ? undefined : "%" },
      );
    }
    case "duration":
      return field(
        () => <Input placeholder={t().durationPlaceholder} value={text(props.value)} onInput={(value) => props.onChange(value)} />,
        {
          name: props.field.id,
        },
      );
    case "boolean":
      return (
        <Field
          label={required() ? null : label()}
          required={required()}
          error={props.error}
          optional={required() ? undefined : p().optional}
        >
          <Check
            label={label()}
            labelHidden={!required()}
            description={hint()}
            checked={props.value === true}
            onChange={(checked) => props.onChange(checked)}
          />
        </Field>
      );
    case "date":
    case "datetime": {
      const withTime = props.field.type === "datetime" || config().includeTime === true;
      if (!withTime)
        return field(() => (
          <DateInput
            placeholder={p().datePlaceholder}
            value={text(props.value)}
            timeZone={zone()}
            onInput={(value) => props.onChange(value)}
          />
        ));
      // The control owns partial and invalid date/time input; only complete wall times cross the timezone boundary.
      const wallTime = () => {
        const stored = text(props.value);
        if (!stored) return "";
        try {
          return instantToZonedInput(stored, zone());
        } catch {
          return stored;
        }
      };
      return field(() => (
        <DateTimeInput
          value={wallTime()}
          timeZone={zone()}
          onInput={(wall) => {
            if (!wall) return props.onChange("");
            try {
              props.onChange(zonedDateTimeToInstant(wall, zone(), { disambiguation: "earlier" }));
            } catch {
              props.onChange(wall);
            }
          }}
        />
      ));
    }
    case "select": {
      const options = () =>
        ((config().options as Array<{ id: string; label: string }> | undefined) ?? []).map((option) => ({
          value: option.id,
          label: option.label,
        }));
      if (config().multiple)
        return field(() => (
          <Choice
            multiple
            name={props.field.id}
            options={options()}
            value={list(props.value)}
            onChange={(values) => props.onChange(values)}
          />
        ));
      // Short, required/defaulted choices read in place. Optional choices without a default stay clearable Selects.
      if (options().length <= 4 && (required() || list(props.entry.defaultValue).length > 0))
        return field(() => (
          <Choice
            name={props.field.id}
            options={options()}
            value={list(props.value)[0] ?? ""}
            onChange={(value) => props.onChange(value ? [value] : null)}
          />
        ));
      return field(() => (
        <Select
          options={required() ? options() : [{ value: "", label: p().noSelection }, ...options()]}
          placeholder={p().noSelection}
          value={list(props.value)[0] ?? ""}
          onChange={(value) => props.onChange(value ? [value] : null)}
        />
      ));
    }
    case "relation":
      return <RelationField {...props} question={label()} label={label()} hint={hint()} required={required()} />;
    case "object_list":
      // Keep the list's editor and validation; public row-dialog questions use the same v2 labels.
      return field(
        () => (
          <ObjectListInput
            publicForm
            name={props.field.id}
            label={label()}
            required={required()}
            config={props.field.config}
            value={props.value}
            error={props.error}
            dateConfig={props.dateConfig}
            onChange={props.onChange}
            renderCell={(column, name, value, onChange, error, compact) =>
              compact ? (
                <FieldInput
                  compact
                  field={{ ...column, id: name }}
                  entry={{ kind: "user_input", fieldId: name }}
                  value={value()}
                  onChange={onChange}
                  error={error}
                  dateConfig={props.dateConfig}
                />
              ) : (
                <PublicFormField
                  field={{ ...column, id: name }}
                  entry={{ kind: "user_input", fieldId: name, helpText: column.description }}
                  value={value()}
                  onChange={onChange}
                  error={error()}
                  dateConfig={props.dateConfig}
                />
              )
            }
          />
        ),
        { innerError: true },
      );
    case "resource":
      return field(
        () => (
          <ResourceInput
            name={props.field.id}
            label={label()}
            labelHidden
            required={required()}
            error={() => props.error}
            value={props.value}
            onChange={props.onChange}
          />
        ),
        { innerError: true },
      );
    case "principal":
      return field(
        () => (
          <PrincipalInput
            name={props.field.id}
            label={label()}
            labelHidden
            required={required()}
            error={() => props.error}
            value={props.value}
            multi={config().cardinality !== "single"}
            onChange={props.onChange}
          />
        ),
        { innerError: true },
      );
    default:
      return field(() => <Input value={text(props.value)} onInput={(value) => props.onChange(value)} />, { name: props.field.id });
  }
}

/**
 * A linked record: looked up while the person types (through the form's own lookup where its relation is filtered),
 * one or several; with inline create, a new record made together with the form.
 */
function RelationField(props: Props & { question: string; label: string; hint?: string; required: boolean }) {
  const locale = useLocale();
  const t = () => gridsFormMessages.resolve([locale()]).t;
  const p = () => resolvePublicMessages(locale()).t;
  const target = () => (props.field.config as { targetTableId?: unknown }).targetTableId;
  const multi = () => (props.field.config as { cardinality?: unknown }).cardinality !== "single";
  const drafts = () => props.inlineCreates?.()[props.field.id] ?? [];
  const picked = () => list(props.value).filter((id) => !id.startsWith("tmp_"));
  const [names, setNames] = createSignal<Record<string, string>>({});
  const sync = (next: InlineCreateDraft[]) => {
    props.onInlineCreatesChange?.(props.field.id, next);
    props.onChange(multi() ? [...picked(), ...next.map((draft) => draft.tempId)] : next[0] ? [next[0].tempId] : []);
  };
  const create = () => {
    const draft: InlineCreateDraft = { tempId: `tmp_${crypto.randomUUID()}`, data: {} };
    sync(multi() ? [...drafts(), draft] : [draft]);
  };
  const useExisting = () => {
    props.onInlineCreatesChange?.(props.field.id, []);
    props.onChange(multi() ? picked() : []);
  };
  const showLookup = () => !props.entry.inlineCreate?.enabled || multi() || drafts().length === 0;

  return (
    <Show
      when={typeof target() === "string" && (target() as string)}
      fallback={
        <Field
          label={props.label}
          labelText={props.label}
          hint={t().relationMissingTarget}
          required={props.required}
          optional={props.required ? undefined : p().optional}
        >
          <Input value="" disabled />
        </Field>
      }
    >
      {(tableId) => (
        <>
          <Show when={showLookup()}>
            <Field
              label={props.label}
              labelText={props.label}
              hint={props.hint}
              error={props.error}
              required={props.required}
              optional={props.required ? undefined : p().optional}
            >
              <Lookup
                label={props.question}
                value={picked()}
                known={picked().map((id) => ({ value: id, label: props.relationLabels?.[id] ?? names()[id] ?? p().linkedRecord }))}
                limit={10}
                load={async (query, context) => {
                  const items = await fetchRecordLookup({
                    tableId: tableId(),
                    lookupUrl: props.relationLookupUrl,
                    query,
                    limit: context.limit,
                    excludeIds: picked(),
                    signal: context.signal,
                    locale: locale(),
                  });
                  setNames((known) => ({ ...known, ...Object.fromEntries(items.map((item) => [item.id, item.label])) }));
                  props.onRelationLabels?.(Object.fromEntries(items.map((item) => [item.id, item.label])));
                  return { items: items.map((item) => ({ value: item.id, label: item.label })) };
                }}
                onChange={(next) => {
                  // one linked record: the newest pick replaces the one before
                  const chosen = multi() ? next : next.filter((id) => !picked().includes(id)).slice(-1);
                  props.onChange(multi() ? [...chosen, ...drafts().map((draft) => draft.tempId)] : chosen);
                  if (!multi() && chosen.length > 0) props.onInlineCreatesChange?.(props.field.id, []);
                }}
              />
            </Field>
          </Show>
          <Show when={props.entry.inlineCreate?.enabled}>
            <Show when={showLookup() && (multi() || drafts().length === 0)}>
              <PublicFieldDeed>
                <Button icon="plus" type="button" onClick={create}>
                  {t().createNew}
                </Button>
              </PublicFieldDeed>
            </Show>
            <InlineRecords
              {...props}
              tableId={tableId()}
              multi={multi()}
              drafts={drafts()}
              onDraftsChange={sync}
              onCreate={create}
              onUseExisting={useExisting}
            />
          </Show>
          <Show when={!showLookup() && props.error}>{(message) => <PublicFormLine tone="bad">{message()}</PublicFormLine>}</Show>
        </>
      )}
    </Show>
  );
}

/** The records made together with the form: each a quiet frame with the target table's chosen fields. */
function InlineRecords(
  props: Props & {
    tableId: string;
    multi: boolean;
    drafts: InlineCreateDraft[];
    onDraftsChange: (drafts: InlineCreateDraft[]) => void;
    onCreate: () => void;
    onUseExisting: () => void;
  },
) {
  const locale = useLocale();
  const t = () => gridsFormMessages.resolve([locale()]).t;
  const [loaded, setLoaded] = createSignal<FrontendField[]>(props.inlineTargetFields?.[props.tableId] ?? []);
  onMount(async () => {
    if (props.inlineTargetFields?.[props.tableId]) return;
    const response = await apiClient.fields["by-table"][":tableId"].$get({ param: { tableId: props.tableId } });
    if (response.ok) setLoaded(await response.json());
  });
  const configured = () => props.entry.inlineCreate?.fields ?? [];
  const fields = createMemo(() => {
    const order = new Map(configured().map((entry, index) => [entry.fieldId, index]));
    return loaded()
      .filter((field) => !field.deletedAt && order.has(field.id))
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0) || a.position - b.position);
  });
  const entryFor = (field: FrontendField): UserInputEntry => {
    const own = configured().find((entry) => entry.fieldId === field.id);
    return {
      kind: "user_input",
      fieldId: field.id,
      label: own?.label,
      helpText: own?.helpText,
      required: own?.required ?? field.required,
      defaultValue: own?.defaultValue,
      width: own?.width,
    };
  };
  const setValue = (index: number, fieldId: string, value: unknown) => {
    const next = props.drafts.map((draft, i) => (i === index ? { ...draft, data: { ...draft.data, [fieldId]: value } } : draft));
    props.onDraftsChange(props.multi ? next : next.slice(0, 1));
  };
  return (
    <Index each={props.drafts}>
      {(draft, index) => (
        <PublicInlineRecord
          title={draft().existing ? t().relatedRecords : t().newRelatedRecord}
          hint={t().linkedRecordSavedTogether}
          actions={
            <Switch>
              <Match when={props.multi}>
                <Button variant="text" icon="plus" type="button" onClick={props.onCreate}>
                  {t().another}
                </Button>
                <Button
                  variant="text"
                  icon="x"
                  type="button"
                  label={t().removeDraft}
                  onClick={() => props.onDraftsChange(props.drafts.filter((_, i) => i !== index))}
                />
              </Match>
              <Match when={!props.multi}>
                <Button variant="text" type="button" onClick={props.onUseExisting}>
                  {t().useExisting}
                </Button>
              </Match>
            </Switch>
          }
        >
          <Show when={fields().length > 0} fallback={<PublicFormLine>{t().noInlineFields}</PublicFormLine>}>
            <PublicFieldRows
              entries={fields().map((field) => ({ field, width: entryFor(field).width }))}
              pairable={({ field }) =>
                !["relation", "boolean", "object_list", "resource", "principal"].includes(field.type) && !field.config.markdown
              }
            >
              {({ field }) => (
                <PublicFormField
                  field={field}
                  entry={entryFor(field)}
                  value={draft().data[field.id]}
                  onChange={(value) => setValue(index, field.id, value)}
                  error={
                    props.validate
                      ? formFieldError(
                          field,
                          entryFor(field),
                          draft().data[field.id] !== undefined
                            ? draft().data[field.id]
                            : (entryFor(field).defaultValue ?? field.defaultValue),
                          { locale: locale(), dateConfig: props.dateConfig },
                        )
                      : undefined
                  }
                  dateConfig={props.dateConfig}
                />
              )}
            </PublicFieldRows>
          </Show>
        </PublicInlineRecord>
      )}
    </Index>
  );
}
