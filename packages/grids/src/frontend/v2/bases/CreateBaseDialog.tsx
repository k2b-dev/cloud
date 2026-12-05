import { Button, Check, Choice, Dialog, Facts, Field, Icon, Inline, Input, Notice, useLocale, usePhone } from "@k2b/ui/v2";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import { AVAILABLE_TEMPLATE_IDS, type TemplateSummary } from "../../../v2/templates/summaries";
import { v2Paths } from "../paths";
import { basesApi } from "./api";
import { baseColor } from "./identity";
import { basesMessages } from "./messages";

/** The choice of the empty base beside the templates. */
const BLANK = "";
const VIEW_ICONS = { table: "table", tiles: "layout-grid", calendar: "calendar" } as const;

/**
 * Makes a base and opens it (mockup cloud-dev/grids-v2-templates-board v5, part 2): its name, then empty or one of the
 * templates, with what the chosen template makes and whether it writes its examples. The dialog's sign is the chosen
 * template's. `template` is the choice it opens with, such as a card of the first start; the empty base without it.
 */
export default function CreateBaseDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly TemplateSummary[];
  template?: string;
}) {
  const locale = useLocale();
  const phone = usePhone();
  const t = () => basesMessages.resolve([locale()]).t;
  const [name, setName] = createSignal("");
  const [chosen, setChosen] = createSignal(props.template ?? BLANK);
  const [examples, setExamples] = createSignal(true);
  // a missing name stands at its field; a create that failed stands above the buttons (mockup v5)
  const [error, setError] = createSignal<string>();
  const [failed, setFailed] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  // a card of the first start opens the dialog with its template
  createEffect(
    on(
      () => [props.open, props.template] as const,
      ([open, template]) => {
        if (!open) return;
        setChosen(template ?? BLANK);
        setFailed(undefined);
      },
    ),
  );
  const template = () => props.templates.find((entry) => entry.id === chosen());
  const mark = () => {
    const picked = template();
    return picked ? { icon: picked.sign.icon, color: baseColor(picked.sign.color) } : { icon: "database" };
  };
  const counted = (entry: TemplateSummary) =>
    new Intl.ListFormat(locale(), { type: "conjunction" }).format(entry.examples.map(({ table, count }) => `${count} ${table}`));
  const create = async () => {
    if (saving()) return;
    if (!name().trim()) return setError(t().nameMissing);
    const picked = template();
    // the server offers only templates it has; one it does not have fails as the server would answer it (400)
    const offered = picked && AVAILABLE_TEMPLATE_IDS.find((id) => id === picked.id);
    if (picked && !offered) return setFailed(t().createFailed);
    setSaving(true);
    setError(undefined);
    setFailed(undefined);
    try {
      const base = await basesApi.create(
        name().trim(),
        { failed: t().createFailed, needsManage: t().createFailed },
        offered ? { template: offered, examples: examples() } : undefined,
      );
      location.assign(v2Paths.base(base.id));
    } catch (failure) {
      setFailed(failure instanceof Error ? failure.message : t().createFailed);
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().newBase}
      meta={phone() ? undefined : t().newBaseMeta}
      mark={mark()}
      open={props.open}
      onOpenChange={props.onOpenChange}
      wide
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" busy={saving()} onClick={() => void create()}>
            {t().create}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        {/* the name with its label beside it, the choice of template under them across the dialog (mockup v5) */}
        <Field.Beside>
          <Field label={t().name} error={error()} required>
            <Input
              value={name()}
              maxLength={200}
              onInput={(text) => {
                setName(text);
                setError(undefined);
              }}
            />
          </Field>
        </Field.Beside>
        <Field label={t().template}>
          <Choice
            name="template"
            cards
            value={chosen()}
            onChange={setChosen}
            options={[
              { value: BLANK, label: t().blankBase, meta: t().noTablesYet, mark: { icon: "plus" } },
              ...props.templates.map((entry) => ({
                value: entry.id,
                label: entry.title,
                meta: entry.tables.join(", "),
                mark: { icon: entry.sign.icon, color: baseColor(entry.sign.color) },
              })),
            ]}
          />
        </Field>
        <Show when={template()}>
          {(picked) => (
            <>
              <Show when={!phone()}>
                <Facts
                  items={[
                    { label: t().tables, value: <Made items={picked().tables.map((name) => ({ name, icon: "table" }))} /> },
                    ...(picked().views.length
                      ? [
                          {
                            label: t().views,
                            value: <Made items={picked().views.map((view) => ({ name: view.name, icon: VIEW_ICONS[view.kind] }))} />,
                          },
                        ]
                      : []),
                    ...(picked().rules.length
                      ? [{ label: t().rules, value: <Made lines items={picked().rules.map((name) => ({ name }))} /> }]
                      : []),
                  ]}
                />
              </Show>
              <Show when={picked().examples.length}>
                <Check
                  switch
                  label={t().withExamples}
                  checked={examples()}
                  onChange={setExamples}
                  description={phone() ? counted(picked()) : t().examplesHint({ list: counted(picked()) })}
                />
              </Show>
            </>
          )}
        </Show>
        <Show when={failed()}>{(words) => <Notice tone="bad">{words()}</Notice>}</Show>
      </form>
    </Dialog>
  );
}

/**
 * What a template makes, one after another in a line that wraps; a table or view leads with its kind's icon. `lines`
 * sets each on a line of its own, for rules, which are sentences.
 */
const Made = (props: { items: readonly { name: string; icon?: string }[]; lines?: boolean }) => (
  <Show when={!props.lines} fallback={<For each={props.items}>{(made) => <div>{made.name}</div>}</For>}>
    <Inline wrap>
      <For each={props.items}>
        {(made) => (
          <Inline>
            <Show when={made.icon}>{(icon) => <Icon name={icon()} tone="subtle" />}</Show>
            {made.name}
          </Inline>
        )}
      </For>
    </Inline>
  </Show>
);
