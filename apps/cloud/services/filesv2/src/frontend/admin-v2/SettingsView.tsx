import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import {
  Button,
  Canvas,
  Check,
  confirm,
  createDraft,
  Icon,
  Input,
  type NavProps,
  Pane,
  Select,
  UnsavedBar,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import {
  type AdminResult,
  type Area,
  type Availability,
  type Configuration,
  DEFAULT_VERSION_RETENTION,
  type PublicConfiguration,
  type RootSummary,
  VERSION_RETENTION_FIELDS,
  VERSION_RETENTION_LIMITS,
  type VersionRetention,
  validVersionNumber,
} from "../../contracts";
import { versionRuleSentences } from "../version-rule-messages";
import { AdminActionError, read } from "./actions";
import { Disclosure, SettingRow, State } from "./drawing";
import { filesAdminMessages } from "./messages";

export type SettingsData = {
  configuration: PublicConfiguration;
  availability: Availability;
  /** The Cloud root as Filegate answered for it; none when it did not answer. */
  root: RootSummary | null;
  issue: string | null;
  /** How long the installation keeps deleted objects. */
  deletedObjectDays?: number;
};

/**
 * The form's values: every stored key, the token only when typed (empty keeps the stored one). The days stay as typed,
 * so a number that cannot be saved is a change like any other: the bar shows it, and discard takes it back.
 */
type VersionInputs = Record<keyof VersionRetention, string>;
type Draft = Omit<Configuration, "activityRetentionDays"> & { activityRetentionDays: string; versions: VersionInputs; token: string };
const RETENTION = { min: 30, max: 3650 } as const;

/** Numbers that cannot be read show as empty fields, never as the defaults. */
const versionInputs = (versions: VersionRetention | null): VersionInputs => ({
  last: String(versions?.last ?? ""),
  days: String(versions?.days ?? ""),
  weeks: String(versions?.weeks ?? ""),
  months: String(versions?.months ?? ""),
});
const versionNumber = (field: keyof VersionRetention, text: string): number | null =>
  text.trim() !== "" && validVersionNumber(field, Number(text)) ? Number(text) : null;
/** The four numbers as typed, or null while one of them cannot be saved. */
const typedVersions = (inputs: VersionInputs): VersionRetention | null => {
  const last = versionNumber("last", inputs.last);
  const days = versionNumber("days", inputs.days);
  const weeks = versionNumber("weeks", inputs.weeks);
  const months = versionNumber("months", inputs.months);
  return last === null || days === null || weeks === null || months === null ? null : { last, days, weeks, months };
};
const untouched = (inputs: VersionInputs) => VERSION_RETENTION_FIELDS.every((field) => inputs[field] === "");

const draftOf = (configuration: PublicConfiguration): Draft => ({
  url: configuration.url,
  cloud: { ...configuration.cloud },
  freeipa: { ...configuration.freeipa },
  collabora: { ...configuration.collabora },
  activityRetentionDays: String(configuration.activityRetentionDays),
  versions: versionInputs(configuration.versions),
  token: "",
});

/**
 * Einstellungen: rows with the name and one hint on the left and the control at a fixed width on the right, in the
 * sections Filegate (with its connection state), Cloud storages, FreeIPA storages, Collabora Online, Versions and
 * Activity. The paths and the internal addresses fold away with their current values as a short line. A change shows the
 * floating bar; a configuration that cannot be read says so on top with "Konfiguration zurücksetzen". Ported from
 * cloud-dev/files-admin-v2 v2 (screens 24–26).
 */
export default function SettingsView(props: SettingsData & { nav: NavProps }) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const draft = createDraft<Draft>(draftOf(props.configuration));
  const value = () => draft.value();
  const setArea = <A extends "cloud" | "freeipa", K extends keyof Draft[A]>(area: A, key: K, next: Draft[A][K]) =>
    draft.set(area, { ...value()[area], [key]: next } as Draft[A]);
  const setCollabora = <K extends keyof Draft["collabora"]>(key: K, next: Draft["collabora"][K]) =>
    draft.set("collabora", { ...value().collabora, [key]: next });
  const versionLabel = (field: keyof VersionRetention) =>
    ({ last: t().versionsLast, days: t().versionsDays, weeks: t().versionsWeeks, months: t().versionsMonths })[field];
  const versionHint = (field: keyof VersionRetention) =>
    ({ last: t().versionsLastHint, days: t().versionsDaysHint, weeks: t().versionsWeeksHint, months: t().versionsMonthsHint })[field];
  const versionError = (field: keyof VersionRetention) => t().versionsInvalid(VERSION_RETENTION_LIMITS[field]);
  /** The saved numbers cannot be read, and nobody has entered new ones. */
  const versionsKept = () => untouched(draft.stored().versions) && untouched(value().versions);
  const versions = () => typedVersions(value().versions);
  /** A lower number removes versions; so may any number while nobody can read the saved ones. */
  const removesVersions = () => {
    const next = versions();
    const saved = typedVersions(draft.stored().versions);
    return next !== null && (!saved || VERSION_RETENTION_FIELDS.some((field) => next[field] < saved[field]));
  };
  /** What a refused save left: changes to save again, or none, because what was typed here is already saved. */
  const [versionsChanged, setVersionsChanged] = createSignal<"open" | "saved">();
  createEffect(() => {
    // Each notice speaks about one state of the form and goes with it.
    if (versionsChanged() === (draft.dirty() ? "saved" : "open")) setVersionsChanged(undefined);
  });
  const versionsChangedText = () =>
    versionsChanged() === "saved"
      ? t().versionsChangedSaved
      : untouched(draft.stored().versions)
        ? t().versionsUnreadable
        : t().versionsChanged;
  let rule: HTMLDivElement | undefined;
  /**
   * Somebody saved other numbers after this page was read. It takes them over and keeps only what was typed here, so
   * the sentence and the warning speak about the numbers that a save would really replace.
   */
  const takeOverVersions = async () => {
    const result = await read<AdminResult>(
      await apiClient.admin.$get({ query: { view: "settings", includeEntries: "false" } }),
      t().failed,
    );
    const shown = draft.stored();
    const typed = value().versions;
    const current = versionInputs(result.configuration.versions);
    const merged = { ...current };
    for (const field of VERSION_RETENTION_FIELDS) if (typed[field] !== shown.versions[field]) merged[field] = typed[field];
    draft.set("versions", merged);
    draft.saved({ ...shown, versions: current }, shown);
    // The bar has no room for the whole sentence. It stands beside the rule and its warning, where the next look belongs.
    setVersionsChanged(draft.dirty() ? "open" : "saved");
    rule?.scrollIntoView({ block: "center" });
  };
  const save = async (next: Draft) => {
    const days = Number(next.activityRetentionDays);
    if (!Number.isInteger(days) || days < RETENTION.min || days > RETENTION.max) throw new Error(t().retentionInvalid);
    // Numbers nobody changed here are not sent, so they stay as they are saved, also while they cannot be read. Changed
    // ones go with the numbers this page showed: the server refuses them if somebody saved others meanwhile.
    const shown = draft.stored().versions;
    const kept = VERSION_RETENTION_FIELDS.every((field) => next.versions[field] === shown[field]);
    const versions = kept ? null : typedVersions(next.versions);
    if (!versions && !kept) {
      const wrong = VERSION_RETENTION_FIELDS.find((field) => versionNumber(field, next.versions[field]) === null)!;
      throw new Error(`${versionLabel(wrong)}: ${versionError(wrong)}`);
    }
    const { token, versions: inputs, ...stored } = { ...next, activityRetentionDays: days };
    const numbers = versions ? { versions, versionsBefore: typedVersions(shown) } : {};
    try {
      await read(await apiClient.admin.configuration.$put({ json: { ...stored, ...numbers, ...(token ? { token } : {}) } }), t().failed);
    } catch (error) {
      if (!(error instanceof AdminActionError) || error.code !== "versions_changed") throw error;
      // Without the new numbers the server's own sentence stands: read the settings again.
      await takeOverVersions().catch(() => {
        throw error;
      });
      // With nothing left to save the bar goes, so there is no failure to keep for the next change.
      if (!draft.dirty()) return draft.stored();
      throw new Error(t().versionsChangedShort);
    }
    toast(t().saved2, { status: "ok" });
    refreshCurrentPath();
    // the token is never shown again: the form goes back to empty
    return { ...stored, activityRetentionDays: String(days), versions: versions ? versionInputs(versions) : inputs, token: "" };
  };
  const [resetting, setResetting] = createSignal(false);
  const reset = async () => {
    if (
      resetting() ||
      !(await confirm({
        title: t().resetQuestion,
        description: t().resetText(DEFAULT_VERSION_RETENTION),
        confirm: t().resetConfiguration,
        danger: true,
        cancel: t().cancel,
      }))
    )
      return;
    setResetting(true);
    try {
      await read(await apiClient.admin.configuration.$delete({}), t().failed);
      toast(t().done, { status: "ok" });
      refreshCurrentPath();
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().failed, { status: "bad" });
    } finally {
      setResetting(false);
    }
  };
  const available = (area: Area) => area === "cloud" || props.availability.freeipaEnabled;
  const filegateState = (): { tone: "warn" | "quiet"; text: string } =>
    props.configuration.unreadable
      ? { tone: "warn", text: t().defaults }
      : props.issue || !props.root
        ? { tone: "warn", text: t().notConnected }
        : { tone: "quiet", text: t().connected({ root: props.root.name }) };

  const Paths = (pathProps: { area: Area }) => (
    <Disclosure
      chevron={<Icon name="chevron-right" />}
      title={t().paths}
      summary={t().pathsSummary({
        prefix: value()[pathProps.area].prefix,
        homes: value()[pathProps.area].homes,
        groups: value()[pathProps.area].groups,
        archive: value()[pathProps.area].archive,
      })}
    >
      <SettingRow
        label={t().prefix}
        hint={t().prefixHint}
        control={
          <Input
            label={t().prefix}
            value={value()[pathProps.area].prefix}
            onInput={(next) => setArea(pathProps.area, "prefix", next)}
            spellcheck={false}
          />
        }
      />
      <SettingRow
        label={t().homesPath}
        hint={t().relativeHint}
        control={
          <Input
            label={t().homesPath}
            value={value()[pathProps.area].homes}
            onInput={(next) => setArea(pathProps.area, "homes", next)}
            spellcheck={false}
          />
        }
      />
      <SettingRow
        label={t().groupsPath}
        hint={t().relativeHint}
        control={
          <Input
            label={t().groupsPath}
            value={value()[pathProps.area].groups}
            onInput={(next) => setArea(pathProps.area, "groups", next)}
            spellcheck={false}
          />
        }
      />
      <SettingRow
        label={t().archivePathSetting}
        hint={t().relativeHint}
        control={
          <Input
            label={t().archivePathSetting}
            value={value()[pathProps.area].archive}
            onInput={(next) => setArea(pathProps.area, "archive", next)}
            spellcheck={false}
          />
        }
      />
    </Disclosure>
  );

  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().settings} scrollKey="files-admin-settings">
        <Canvas label={t().settings} height="fill">
          <div class="fa">
            <Show when={props.configuration.unreadable}>
              <div class="fa-notice" role="alert">
                <span class="fa-ic">
                  <Icon name="alert-triangle" />
                </span>
                <div>
                  <div class="fa-t1">{t().unreadableTitle}</div>
                  <p>{t().unreadableText}</p>
                  <div class="fa-acts">
                    <Button icon="arrow-back-up" busy={resetting()} onClick={() => void reset()}>
                      {t().resetConfiguration}
                    </Button>
                  </div>
                </div>
              </div>
            </Show>
            <section class="fa-sec" aria-labelledby="fa-set-filegate">
              <div class="fa-sec-h">
                <h2 id="fa-set-filegate">{t().filegate}</h2>
                <span class="fa-stline">
                  <State tone={filegateState().tone}>{filegateState().text}</State>
                </span>
              </div>
              <SettingRow
                label={t().address}
                hint={t().filegateAddressHint}
                control={
                  <Input
                    type="url"
                    label={t().address}
                    value={value().url}
                    placeholder="http://filegate:4000"
                    onInput={(next) => draft.set("url", next)}
                    spellcheck={false}
                  />
                }
              />
              <SettingRow
                label={t().token}
                hint={
                  props.configuration.unreadable
                    ? t().tokenUnreadable
                    : props.configuration.tokenConfigured
                      ? t().tokenPresent
                      : t().tokenMissing
                }
                control={
                  <Input
                    type="password"
                    label={t().token}
                    value={value().token}
                    placeholder={
                      props.configuration.tokenConfigured && !props.configuration.unreadable ? "••••••••••••" : t().tokenPlaceholder
                    }
                    autocomplete="new-password"
                    onInput={(next) => draft.set("token", next)}
                  />
                }
              />
            </section>
            <section class="fa-sec" aria-labelledby="fa-set-cloud">
              <div class="fa-sec-h">
                <h2 id="fa-set-cloud">{t().cloudStorages}</h2>
              </div>
              <p class="fa-lead">{t().cloudStoragesLead}</p>
              <SettingRow
                toggle
                label={t().active}
                hint={available("cloud") ? undefined : t().areaUnavailable}
                control={
                  <Check
                    switch
                    label={value().cloud.enabled ? t().on : t().off}
                    checked={value().cloud.enabled}
                    disabled={!available("cloud") && !value().cloud.enabled}
                    onChange={(next) => setArea("cloud", "enabled", next)}
                  />
                }
              />
              <SettingRow
                label={t().root}
                hint={t().rootHint}
                control={
                  <Input
                    label={t().root}
                    value={value().cloud.root}
                    onInput={(next) => setArea("cloud", "root", next)}
                    spellcheck={false}
                  />
                }
              />
              <SettingRow
                label={t().newStorage}
                hint={t().newStorageHint}
                control={
                  <Select
                    label={t().newStorage}
                    options={[
                      { value: "filegate", label: t().filegate },
                      { value: "s3", label: t().objectStorage },
                    ]}
                    value={value().url ? (value().cloud.newStorage ?? "filegate") : "s3"}
                    disabled={!value().url}
                    onChange={(next) => setArea("cloud", "newStorage", next === "s3" ? "s3" : "filegate")}
                  />
                }
              />
              <SettingRow
                toggle
                label={t().autoCreate}
                hint={t().autoCreateHint}
                control={
                  <Check
                    switch
                    label={value().cloud.autoCreate ? t().on : t().off}
                    checked={value().cloud.autoCreate}
                    disabled={!value().cloud.enabled}
                    onChange={(next) => setArea("cloud", "autoCreate", next)}
                  />
                }
              />
              <SettingRow
                toggle
                label={t().autoArchive}
                hint={t().autoArchiveHint}
                control={
                  <Check
                    switch
                    label={value().cloud.autoArchive ? t().on : t().off}
                    checked={value().cloud.autoArchive}
                    disabled={!value().cloud.enabled}
                    onChange={(next) => setArea("cloud", "autoArchive", next)}
                  />
                }
              />
              <Paths area="cloud" />
            </section>
            <section class="fa-sec" aria-labelledby="fa-set-freeipa">
              <div class="fa-sec-h">
                <h2 id="fa-set-freeipa">{t().freeipaStorages}</h2>
              </div>
              <p class="fa-lead">{t().freeipaStoragesLead}</p>
              <SettingRow
                toggle
                label={t().active}
                hint={available("freeipa") ? undefined : t().areaUnavailable}
                control={
                  <Check
                    switch
                    label={value().freeipa.enabled ? t().on : t().off}
                    checked={value().freeipa.enabled}
                    disabled={!available("freeipa") && !value().freeipa.enabled}
                    onChange={(next) => setArea("freeipa", "enabled", next)}
                  />
                }
              />
              <SettingRow
                label={t().root}
                hint={t().freeipaRootHint}
                control={
                  <Input
                    label={t().root}
                    value={value().freeipa.root}
                    onInput={(next) => setArea("freeipa", "root", next)}
                    spellcheck={false}
                  />
                }
              />
              <SettingRow
                toggle
                label={t().freeipaAutoCreate}
                hint={t().freeipaAutoCreateHint}
                control={
                  <Check
                    switch
                    label={value().freeipa.autoCreate ? t().on : t().off}
                    checked={value().freeipa.autoCreate}
                    disabled={!value().freeipa.enabled}
                    onChange={(next) => setArea("freeipa", "autoCreate", next)}
                  />
                }
              />
              <Paths area="freeipa" />
            </section>
            <section class="fa-sec" aria-labelledby="fa-set-collabora">
              <div class="fa-sec-h">
                <h2 id="fa-set-collabora">{t().collabora}</h2>
                <span class="fa-stline">
                  <span class="fa-state" data-tone="quiet">
                    {value().collabora.url ? t().editingOn : t().editingOff}
                  </span>
                </span>
              </div>
              <SettingRow
                label={t().address}
                hint={t().collaboraAddressHint}
                control={
                  <Input
                    type="url"
                    label={t().address}
                    value={value().collabora.url}
                    placeholder="https://office.example.org"
                    onInput={(next) => setCollabora("url", next)}
                    spellcheck={false}
                  />
                }
              />
              <SettingRow
                label={t().documentFormat}
                control={
                  <Select
                    label={t().documentFormat}
                    options={[
                      { value: "odf", label: t().formatOdf },
                      { value: "ooxml", label: t().formatOoxml },
                    ]}
                    value={value().collabora.documentFormat}
                    onChange={(next) => setCollabora("documentFormat", next === "ooxml" ? "ooxml" : "odf")}
                  />
                }
              />
              <details class="fa-disc">
                <summary>
                  <span class="fa-chev">
                    <Icon name="chevron-right" />
                  </span>
                  {t().internalAddresses}
                  <span class="fa-muted">· {t().internalSummary}</span>
                </summary>
                <SettingRow
                  label={t().internalUrl}
                  hint={t().internalUrlHint}
                  control={
                    <Input
                      type="url"
                      label={t().internalUrl}
                      value={value().collabora.internalUrl}
                      placeholder="http://collabora:9980"
                      onInput={(next) => setCollabora("internalUrl", next)}
                      spellcheck={false}
                    />
                  }
                />
                <SettingRow
                  label={t().wopiOrigin}
                  hint={t().wopiOriginHint}
                  control={
                    <Input
                      type="url"
                      label={t().wopiOrigin}
                      value={value().collabora.wopiOrigin}
                      placeholder="http://gateway:3000"
                      onInput={(next) => setCollabora("wopiOrigin", next)}
                      spellcheck={false}
                    />
                  }
                />
              </details>
            </section>
            <section class="fa-sec" aria-labelledby="fa-set-versions">
              <div class="fa-sec-h">
                <h2 id="fa-set-versions">{t().versionsTitle}</h2>
              </div>
              <p class="fa-lead">{t().versionsScope}</p>
              <For each={VERSION_RETENTION_FIELDS}>
                {(field) => {
                  const id = `fa-versions-${field}`;
                  const invalid = () => !versionsKept() && versionNumber(field, value().versions[field]) === null;
                  return (
                    <SettingRow
                      label={versionLabel(field)}
                      hint={versionHint(field)}
                      control={
                        <>
                          <Input
                            type="number"
                            label={versionLabel(field)}
                            min={VERSION_RETENTION_LIMITS[field].min}
                            max={VERSION_RETENTION_LIMITS[field].max}
                            value={value().versions[field]}
                            invalid={invalid()}
                            describedBy={id}
                            onInput={(next) => draft.set("versions", { ...value().versions, [field]: next })}
                          />
                          <span id={id} class="fa-muted fa-small" data-invalid={invalid() ? "" : undefined} aria-live="polite">
                            {invalid() ? versionError(field) : t().versionsRange(VERSION_RETENTION_LIMITS[field])}
                          </span>
                        </>
                      }
                    />
                  );
                }}
              </For>
              <div class="fa-rule" role="status" ref={rule}>
                <Show when={versionsChanged()}>
                  <p class={versionsChanged() === "open" ? "fa-rule-warn" : undefined}>
                    <Icon name={versionsChanged() === "open" ? "alert-triangle" : "info-circle"} /> {versionsChangedText()}
                  </p>
                </Show>
                <Show when={versions()} fallback={<p>{versionsKept() ? t().versionsUnreadable : t().versionsNoRule}</p>}>
                  {(rule) => <p>{versionRuleSentences(locale(), rule())}</p>}
                </Show>
                <Show when={removesVersions()}>
                  <p class="fa-rule-warn">
                    <Icon name="alert-triangle" /> {t().versionsLower}
                  </p>
                </Show>
              </div>
              <Show when={props.deletedObjectDays}>
                {(days) => <p class="fa-muted fa-small">{t().versionsBucket({ days: days() })}</p>}
              </Show>
            </section>
            <section class="fa-sec" aria-labelledby="fa-set-activity">
              <div class="fa-sec-h">
                <h2 id="fa-set-activity">{t().activity}</h2>
              </div>
              <SettingRow
                label={t().activityKeep}
                hint={t().activityKeepHint}
                control={
                  <>
                    <Input
                      type="number"
                      label={t().activityKeep}
                      min={RETENTION.min}
                      max={RETENTION.max}
                      value={value().activityRetentionDays}
                      onInput={(next) => draft.set("activityRetentionDays", next)}
                      end={<span class="fa-muted">{t().days}</span>}
                    />
                    <span class="fa-muted fa-small">{t().retentionRange}</span>
                  </>
                }
              />
            </section>
          </div>
        </Canvas>
        <UnsavedBar draft={draft} onSave={save} />
      </Pane>
    </AdminWorkspace>
  );
}
