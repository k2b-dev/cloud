import { replaceUrl, swapPage } from "@k2b/ssr/nav";
import { Button, Check, Choice, Dialog, Facts, Field, Inline, Input, Text, useLocale, usePhone } from "@k2b/ui/v2";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import { BASE_CREATE_MS, BASE_CREATE_WAIT_MS } from "../../../v2/create-budget";
import { AVAILABLE_TEMPLATE_IDS, type TemplateSummary } from "../../../v2/templates/summaries";
import { v2Paths } from "../paths";
import { transferMessages } from "../transfer/messages";
import { basesApi } from "./api";
import { baseColor } from "./identity";
import { basesMessages } from "./messages";

/** The choice of the empty base beside the templates. */
const BLANK = "";
const VIEW_ICONS = { table: "table", tiles: "layout-grid", calendar: "calendar" } as const;

/** What the address asks for: the dialog "Neue Base" open, with a template the dialog offers or the empty base. */
export type NewBaseAsked = { template?: string };

/**
 * Reads `?new=base&template=…` (the server page, from its query), so a reload shows the dialog as it was; a template
 * the dialog does not offer opens the empty base.
 */
export const newBaseAsked = (
  query: { new?: string; template?: string },
  templates: readonly TemplateSummary[],
): NewBaseAsked | undefined =>
  query.new === "base" ? { template: templates.find((entry) => entry.id === query.template)?.id } : undefined;

/** The open dialog and its choice in the address, replaced in place; closed, the address no longer asks for it. */
const keepAddress = (open: boolean, template: string) => {
  const url = new URL(location.href);
  if (!open && url.searchParams.get("new") !== "base") return;
  if (open) url.searchParams.set("new", "base");
  else url.searchParams.delete("new");
  if (open && template) url.searchParams.set("template", template);
  else url.searchParams.delete("template");
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${location.pathname}${location.search}${location.hash}`) replaceUrl(next);
};

/**
 * Makes a base and opens it (mockup cloud-dev/grids-v2-templates-board v5, part 2): its name, then empty or one of the
 * templates, with what the chosen template makes and whether it writes its examples. The dialog's sign is the chosen
 * template's. `template` is the choice it opens with, such as a card of the first start; the empty base without it.
 * The address keeps the open dialog and its choice, so a reload shows it again. While the base is being made nothing
 * closes the dialog, so the new base opens or the failure shows in it.
 */
export default function CreateBaseDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly TemplateSummary[];
  template?: string;
  /** "Aus einer Datei" at the start of the foot: closes this dialog and starts a new base from a file. */
  onFromFile?: () => void;
}) {
  const locale = useLocale();
  const phone = usePhone();
  const t = () => basesMessages.resolve([locale()]).t;
  const [name, setName] = createSignal("");
  const [chosen, setChosen] = createSignal(props.template ?? BLANK);
  const [examples, setExamples] = createSignal(true);
  // a missing name stands at its field; a create that failed is said in the foot, at the buttons (mockup v5), where
  // it moves nothing: short beside them, long on a line above them
  const [error, setError] = createSignal<string>();
  const [failed, setFailed] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  // the server did not answer within its own budget: until Grids knows whether the base came, there is no "Anlegen"
  const [slow, setSlow] = createSignal(false);
  const [unsure, setUnsure] = createSignal<{ name: string; since: number }>();
  // a card of the first start opens the dialog with its template
  createEffect(
    on(
      () => [props.open, props.template] as const,
      ([open, template]) => {
        if (!open) return;
        setChosen(template ?? BLANK);
        setFailed(undefined);
        setUnsure(undefined);
      },
    ),
  );
  createEffect(on([() => props.open, chosen], ([open, choice]) => keepAddress(open, choice)));
  const template = () => props.templates.find((entry) => entry.id === chosen());
  const mark = () => {
    const picked = template();
    return picked ? { icon: picked.sign.icon, color: baseColor(picked.sign.color) } : { icon: "database" };
  };
  const counted = (entry: TemplateSummary) =>
    new Intl.ListFormat(locale(), { type: "conjunction" }).format(entry.examples.map(({ table, count }) => `${count} ${table}`));
  const create = async () => {
    // while it is open whether the last create made the base, only a look decides (also for Enter in the name)
    if (saving() || unsure()) return;
    if (!name().trim()) return setError(t().nameMissing);
    const picked = template();
    // the server offers only templates it has; one it does not have fails as the server would answer it (400)
    const offered = picked && AVAILABLE_TEMPLATE_IDS.find((id) => id === picked.id);
    if (picked && !offered) return setFailed(t().createFailed);
    setSaving(true);
    setError(undefined);
    setFailed(undefined);
    const since = Date.now();
    // the server holds a create at most its budget from receipt; past that and a margin the answer will not come, and
    // the base either stands or was never made
    const late = new AbortController();
    const limit = setTimeout(() => late.abort(), BASE_CREATE_WAIT_MS);
    try {
      const base = await basesApi.create(
        name().trim(),
        { failed: t().createFailed, needsManage: t().createFailed },
        offered ? { template: offered, examples: examples() } : undefined,
        { signal: late.signal },
      );
      void swapPage(template()?.code ? v2Paths.automations(base.id) : v2Paths.base(base.id));
    } catch (failure) {
      if (late.signal.aborted) return look({ name: name().trim(), since });
      setFailed(failure instanceof Error ? failure.message : t().createFailed);
      setSaving(false);
    } finally {
      clearTimeout(limit);
    }
  };
  // Looks through the bases, a page of the API's 1000 after the other, for one of this name that changed since the
  // create began (with the server's budget as room for the clocks): it opens it. None: the create may start again.
  // The look fails: the dialog offers only to look again, never a second create that could make a second base.
  // A base still installing has no grant yet and does not show; its installation has its own deadline inside the
  // server's budget (createBase), after which the base is published or removed, so by now it stands or is gone.
  const look = async (asked: { name: string; since: number }) => {
    setUnsure(undefined);
    setFailed(undefined);
    setSlow(true);
    setSaving(true);
    const words = { failed: t().createFailed, needsManage: t().createFailed };
    try {
      let after: string | undefined;
      while (true) {
        const page = await basesApi.list(words, after);
        const made = page.find((base) => base.name === asked.name && Date.parse(base.updatedAt) >= asked.since - BASE_CREATE_MS);
        if (made) return void swapPage(template()?.code ? v2Paths.automations(made.id) : v2Paths.base(made.id));
        if (page.length < 1000) break;
        after = page.at(-1)?.id;
      }
      setFailed(t().createNotMade);
    } catch {
      setUnsure(asked);
      setFailed(t().createUnknown);
    }
    setSlow(false);
    setSaving(false);
  };
  return (
    <Dialog
      title={t().newBase}
      meta={phone() ? undefined : t().newBaseMeta}
      mark={mark()}
      open={props.open}
      onOpenChange={props.onOpenChange}
      busy={saving()}
      status={slow() ? <Text>{t().createSlow}</Text> : failed() ? <Text tone="bad">{failed()}</Text> : undefined}
      wide
      footStart={
        props.onFromFile && (
          <Button
            variant="text"
            icon="file-import"
            disabled={saving()}
            onClick={() => {
              props.onOpenChange(false);
              props.onFromFile?.();
            }}
          >
            {transferMessages.resolve([locale()]).t.fromFile}
          </Button>
        )
      }
      foot={
        <>
          <Button disabled={saving()} onClick={() => props.onOpenChange(false)}>
            {t().cancel}
          </Button>
          <Show
            when={unsure()}
            fallback={
              <Button variant="primary" busy={saving()} onClick={() => void create()}>
                {t().create}
              </Button>
            }
          >
            {(asked) => (
              <Button variant="primary" busy={saving()} onClick={() => void look(asked())}>
                {t().lookAgain}
              </Button>
            )}
          </Show>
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
                  lines
                  fixedLabels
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
    <Inline wrap loose>
      <For each={props.items}>{(made) => <Text icon={made.icon}>{made.name}</Text>}</For>
    </Inline>
  </Show>
);
