/**
 * Admin button for notebook-app-level settings on `/admin/notebooks`.
 *
 * Click → opens a modal that lists every setting in the `notebooks`
 * group (read from `GET /api/notebooks/admin/settings`). Each setting
 * is rendered as a labelled input picking the right widget for its
 * kind. Save submits the changed values via `PUT /admin/settings/:key`.
 *
 * Extensible by design: future settings just need a `defaults.ts`
 * entry — they auto-appear in this modal without any frontend change.
 */

import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  ButtonLink,
  dialogCore,
  InlineGuidance,
  NumberInput,
  PanelDialog,
  Placeholder,
  panelDialogOptions,
  TagsInput,
  TextInput,
  toast,
  useLocale,
} from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import { notebooksAdminMessages } from "../admin-messages";

type SettingEntry = {
  key: string;
  label: string;
  kind: string;
  description: string;
  default: unknown;
  value: unknown;
  isCustom: boolean;
  /** A saved value exists that this application cannot read; `value` is the one in use. */
  unreadable: boolean;
};

const fetchSettings = async (signal: AbortSignal, locale: string): Promise<SettingEntry[]> => {
  const t = notebooksAdminMessages.resolve([locale]).t;
  const res = await apiClient.admin.settings.$get(undefined, { init: { signal } });
  if (!res.ok) throw new Error(t.loadSettingsFailed({ status: res.status }));
  return await res.json();
};

const updateSetting = async (
  key: string,
  value: unknown,
  replaceUnreadable: boolean,
  signal: AbortSignal,
  locale: string,
): Promise<void> => {
  const t = notebooksAdminMessages.resolve([locale]).t;
  const res = await apiClient.admin.settings[":key"].$put(
    {
      param: { key },
      // The row shows the unreadable warning, so a changed value is an explicit replacement.
      json: replaceUnreadable ? { value, replaceUnreadable } : { value },
    },
    { init: { signal } },
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message ?? t.updateSettingFailed({ key }));
  }
};

/** Visual unit suffix derived from the setting key. Convention beats
 *  schema for two entries — keeps the SettingEntry type generic and
 *  the modal renderer free to grow more suffixes as new settings
 *  appear. Returns `null` when no suffix applies. */
const unitSuffixForKey = (key: string): string | null => {
  if (key.endsWith("_mb")) return "MB";
  if (key.endsWith("_px")) return "px";
  return null;
};

/**
 * Renders one setting row. The input type is picked per `entry.kind`:
 *
 *  - `number` (incl. `_mb` / `_px` suffix keys) → `<input type="number">`
 *    with optional unit pill on the right edge.
 *  - `string_list` → tags input; the value round-trips as a list.
 *  - everything else → text input, value round-trips as a string and
 *    the API validates per the registered SettingDef.
 *
 * Unknown kinds also fall back to text, so adding a new `kind` in
 * `defaults.ts` doesn't crash the modal — the value still flows
 * through the backend validator.
 */
const SettingRow = (props: { entry: SettingEntry; disabled: boolean; error?: string; onChange: (value: unknown) => void }) => {
  // Input focus handlers read the entry value outside a Solid owner.
  const entry = createMemo(() => props.entry);
  const locale = useLocale();
  const t = () => notebooksAdminMessages.resolve([locale()]).t;
  const entryValue = () => entry().value ?? entry().default ?? "";
  const [value, setValue] = createSignal("");
  createEffect(() => {
    const next = entryValue();
    setValue(typeof next === "string" ? next : String(next));
  });

  const isNumber = entry().kind === "number";
  const suffix = unitSuffixForKey(entry().key);
  const label = () => t().settingLabel({ key: entry().key, label: entry().label });
  const description = () => t().settingDescription({ key: entry().key, description: entry().description });

  const handleValue = (raw: string) => {
    setValue(raw);
    // For number kinds we parse before handing the value off so the
    // PUT body matches the backend validator's expectation. Empty
    // string → null (resets to default per existing service contract).
    if (isNumber) {
      const parsed = raw.trim() === "" ? null : Number(raw);
      props.onChange(parsed);
    } else {
      props.onChange(raw);
    }
  };

  return (
    <div class="flex flex-col gap-1.5">
      <Switch
        fallback={
          <TextInput
            disabled={props.disabled}
            id={`setting-${entry().key}`}
            label={label()}
            description={description()}
            value={value}
            onValueChange={handleValue}
            placeholder={String(entry().default ?? "")}
            error={() => props.error}
          />
        }
      >
        <Match when={isNumber}>
          <NumberInput
            disabled={props.disabled}
            id={`setting-${entry().key}`}
            label={label()}
            description={description()}
            value={() => (value().trim() === "" ? null : Number(value()))}
            onValueChange={(next) => handleValue(next === null ? "" : String(next))}
            suffix={suffix ? <span class="font-mono text-[11px]">{suffix}</span> : undefined}
            error={() => props.error}
          />
        </Match>
        <Match when={entry().kind === "string_list"}>
          <TagsInput
            disabled={props.disabled}
            id={`setting-${entry().key}`}
            label={label()}
            description={description()}
            value={() => (Array.isArray(entryValue()) ? (entryValue() as unknown[]).map(String) : [])}
            onValueChange={props.onChange}
            error={() => props.error}
          />
        </Match>
      </Switch>
      <Show when={entry().unreadable}>
        <InlineGuidance tone="warning" icon="ti ti-alert-triangle">
          {t().settingUnreadable}
        </InlineGuidance>
      </Show>
    </div>
  );
};

const SettingsBody = (props: { close: () => void }) => {
  const locale = useLocale();
  const t = () => notebooksAdminMessages.resolve([locale()]).t;
  const entries = query.create({
    source: () => "notebooks-settings",
    load: (_source, { abortSignal }) => fetchSettings(abortSignal, locale()),
  });
  const [pending, setPending] = createSignal<ReadonlyMap<string, unknown>>(new Map());
  const [saveOutcome, setSaveOutcome] = createSignal<{ applied: number; failed?: string; failedKey?: string; warning?: string } | null>(
    null,
  );
  const [reconciling, setReconciling] = createSignal(false);
  const removePending = (keys: Iterable<string>) => {
    setPending((current) => {
      const next = new Map(current);
      for (const key of keys) next.delete(key);
      return next;
    });
  };
  const save = mutation.create<
    { attempted: ReadonlyArray<readonly [string, unknown]>; appliedKeys: string[]; failed?: string; failedKey?: string },
    ReadonlyArray<readonly [string, unknown]>
  >({
    mutation: async (changes, { abortSignal }) => {
      const appliedKeys: string[] = [];
      for (const [key, value] of changes) {
        try {
          const unreadable = entries.data()?.find((entry) => entry.key === key)?.unreadable === true;
          await updateSetting(key, value, unreadable, abortSignal, locale());
          appliedKeys.push(key);
        } catch (error) {
          if (abortSignal.aborted) throw error;
          return {
            attempted: changes,
            appliedKeys,
            failed: error instanceof Error ? error.message : t().updateSettingFailed({ key }),
            failedKey: key,
          };
        }
      }
      return { attempted: changes, appliedKeys };
    },
    onSuccess: (outcome) => {
      if (outcome.failed) {
        setReconciling(true);
        void entries
          .invalidate()
          .then(() => {
            const appliedKeys = new Set(outcome.appliedKeys);
            const canonical = new Map((entries.data() ?? []).map((entry) => [entry.key, entry.value]));
            for (const [key, value] of outcome.attempted) {
              if (Object.is(canonical.get(key), value)) appliedKeys.add(key);
            }
            removePending(appliedKeys);
            setSaveOutcome({ applied: appliedKeys.size, failed: outcome.failed, failedKey: outcome.failedKey });
          })
          .catch(() => {
            removePending(outcome.appliedKeys);
            setSaveOutcome({
              applied: outcome.appliedKeys.length,
              failed: outcome.failed,
              failedKey: outcome.failedKey,
              warning: t().settingsReloadWarning,
            });
          })
          .finally(() => setReconciling(false));
        return;
      }
      removePending(outcome.appliedKeys);
      toast.success(t().settingsSaved);
      props.close();
      refreshCurrentPath();
    },
  });
  onCleanup(() => save.abort());

  const onChange = (key: string, value: unknown) => {
    setPending((current) => new Map(current).set(key, value));
    setSaveOutcome(null);
  };
  const close = () => {
    if (!save.loading() && !reconciling()) props.close();
  };

  const onSave = () => {
    const changes = [...pending().entries()];
    if (changes.length === 0) {
      props.close();
      return;
    }
    if (!save.loading() && !reconciling()) void save.mutate(changes);
  };

  return (
    <PanelDialog>
      <PanelDialog.Header title={t().notebookSettings} subtitle={t().settingsSubtitle} icon="ti ti-settings" close={close} />
      <PanelDialog.Body>
        <PanelDialog.Section title={t().settings} subtitle={t().settingsSectionSubtitle} icon="ti ti-adjustments">
          <Show when={!entries.loading()} fallback={<Placeholder state="loading" align="left" title={t().loadingSettings} />}>
            <Show
              when={!entries.error()}
              fallback={
                <Placeholder
                  state="error"
                  align="left"
                  title={t().settingsLoadFailed}
                  description={entries.error()?.message}
                  action={
                    <Button size="sm" variant="secondary" onClick={() => void entries.refresh()}>
                      {t().retry}
                    </Button>
                  }
                />
              }
            >
              <Show
                when={(entries.data() ?? []).length > 0}
                fallback={<Placeholder align="left" class="px-0 py-2" description={t().noSettings} />}
              >
                <div class="flex flex-col gap-3">
                  <For each={entries.data() ?? []}>
                    {(entry) => (
                      <SettingRow
                        disabled={save.loading() || reconciling()}
                        entry={pending().has(entry.key) ? { ...entry, value: pending().get(entry.key) } : entry}
                        error={saveOutcome()?.failedKey === entry.key ? saveOutcome()?.failed : undefined}
                        onChange={(value) => onChange(entry.key, value)}
                      />
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </Show>

          <Show when={saveOutcome()}>
            {(outcome) => (
              <p class={outcome().failed ? "text-xs text-red-600 dark:text-red-400" : "text-xs text-amber-700 dark:text-amber-300"}>
                {outcome().applied > 0 ? `${t().savedCount({ count: outcome().applied })} ` : ""}
                {outcome().failedKey ? t().checkMarkedField : outcome().failed} {outcome().warning}
              </p>
            )}
          </Show>
        </PanelDialog.Section>
      </PanelDialog.Body>
      <PanelDialog.Footer>
        <ButtonLink href="/admin/observability/jobs?search=notebooks%3Areindex" variant="secondary" size="sm">
          <i class="ti ti-calendar-time text-sm" />
          {t().reindexJob}
        </ButtonLink>
        <div class="flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={close} disabled={save.loading() || reconciling()}>
            {t().cancel}
          </Button>
          <Button type="button" size="sm" onClick={onSave} loading={save.loading() || reconciling()} loadingLabel={t().saving}>
            <i class="ti ti-check text-sm" />
            {t().save}
          </Button>
        </div>
      </PanelDialog.Footer>
    </PanelDialog>
  );
};

/**
 * The app's settings for administrators, in the v1 panel dialog until v2 has `Setting` (look rule 10, #4223).
 * k2b-ui gap: Setting.
 */
export const openNotebooksAppSettings = () => dialogCore.open<void>((close) => <SettingsBody close={() => close()} />, panelDialogOptions);
