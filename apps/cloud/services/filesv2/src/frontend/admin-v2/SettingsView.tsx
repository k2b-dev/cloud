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
  sameValue,
  UnsavedBar,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { batch, createSignal, For, Show } from "solid-js";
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

/** Numbers as they are saved: "020" is 20. What cannot be saved stays as typed. */
const tidy = (draft: Draft): Draft => {
  const versions = typedVersions(draft.versions);
  const days = Number(draft.activityRetentionDays);
  return {
    ...draft,
    activityRetentionDays: draft.activityRetentionDays.trim() === "" || Number.isNaN(days) ? draft.activityRetentionDays : String(days),
    versions: versions ? versionInputs(versions) : draft.versions,
  };
};
/**
 * One level of values: what is saved now, with what was typed here on top. `known` is what the page showed as saved and
 * all it tried to save since. Only a value that equals all of them is untouched: one that was typed back while a save ran
 * equals what the page showed, but not what it sent.
 */
const typedOver = <T extends object>(saved: T, known: T[], typed: T): T => {
  const merged = { ...saved };
  for (const key in typed) if (known.some((values) => values[key] !== typed[key])) merged[key] = typed[key];
  return merged;
};
const withTyped = (saved: Draft, known: Draft[], typed: Draft): Draft => {
  const area = <K extends "cloud" | "freeipa" | "collabora" | "versions">(key: K) =>
    typedOver(
      saved[key],
      known.map((values) => values[key]),
      typed[key],
    );
  return {
    ...typedOver(saved, known, typed),
    cloud: area("cloud"),
    freeipa: area("freeipa"),
    collabora: area("collabora"),
    versions: area("versions"),
  };
};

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
  /**
   * What this page sent without getting an answer: any of it may be saved, also later than the page reads. It counts until
   * a save is answered, the page sees it saved, or the person discards and the page could read what is saved.
   */
  const [unanswered, setUnanswered] = createSignal<Draft[]>([]);
  /** What the page showed as saved and all it tried to save since. */
  const known = () => [draft.stored(), ...unanswered()];
  /** The draft for the bar, which also stays while a save has no answer, whatever the fields show. */
  const form: typeof draft = {
    ...draft,
    changes: () => draft.changes() || Math.min(unanswered().length, 1),
    dirty: () => draft.dirty() || unanswered().length > 0,
    discard: () => {
      draft.discard();
      if (unanswered().length > 0) void showSaved();
    },
  };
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
  /**
   * Whether somebody else changed the numbers since this page was read. The notice about it and the bar both follow from
   * `form`, what is saved against what is typed, so the notice asks to save exactly while the bar offers it.
   */
  const [othersChanged, setOthersChanged] = createSignal(false);
  const notice = (): { text: string; open: boolean } | null => {
    if (!othersChanged() || versionsKept()) return null;
    if (!form.dirty()) return { text: t().versionsChangedSaved, open: false };
    return { text: untouched(draft.stored().versions) ? t().versionsUnreadable : t().versionsChanged, open: true };
  };
  let rule: HTMLDivElement | undefined;
  const readSaved = async (): Promise<Draft> => {
    const { configuration } = await read<AdminResult>(
      await apiClient.admin.$get({ query: { view: "settings", includeEntries: "false" } }),
      t().failed,
    );
    return configuration.unreadable ? { ...draft.stored(), versions: versionInputs(null) } : draftOf(configuration);
  };
  /** Counts the saves, so a slower read does not undo what a later save found out. */
  let saves = 0;
  /** After "Discard" while a save has no answer: the fields show what is saved as soon as the page can read it. */
  const showSaved = async () => {
    const before = saves;
    const discarded = value();
    try {
      const saved = await readSaved();
      if (before !== saves) return;
      batch(() => {
        draft.saved(saved, discarded);
        setUnanswered([]);
      });
    } catch {
      if (before === saves) toast(t().saveUnsure, { status: "bad" });
    }
  };
  /**
   * After a save that did not simply succeed the page reads what is saved now and keeps only what was typed here, also
   * while the save ran. A number that is saved already, by this page or by somebody else, is then no change any more.
   */
  const takeOver = async (refused: boolean, sent: Draft) => {
    const saved = await readSaved();
    const before = known();
    const all = [...before, sent];
    const merged = withTyped(saved, all, tidy(value()));
    // A refusal proves that somebody else changed the numbers, unless an earlier save of this page may have done it.
    // Numbers that this page sent are never somebody else's.
    const others =
      (refused && unanswered().length === 0) ||
      VERSION_RETENTION_FIELDS.some((field) => all.every((values) => values.versions[field] !== saved.versions[field]));
    // A token is never shown, so it says nothing about what is saved.
    const isSaved = (values: Draft) => sameValue(withTyped(saved, before, { ...values, token: "" }), saved);
    const arrived = !refused && isSaved(sent);
    const open = refused ? unanswered() : [...unanswered(), sent];
    batch(() => {
      draft.saved(saved);
      draft.set("url", merged.url);
      draft.set("cloud", merged.cloud);
      draft.set("freeipa", merged.freeipa);
      draft.set("collabora", merged.collabora);
      draft.set("activityRetentionDays", merged.activityRetentionDays);
      draft.set("versions", merged.versions);
      draft.set("token", merged.token);
      setUnanswered(open.some(isSaved) ? [] : open);
      if (others || arrived) setOthersChanged(others);
    });
    // The bar has no room for a whole sentence, so the notice stands beside the rule and its warning. The page goes there
    // in the next frame: a bar that leaves gives the focus back to its field first, and that scrolls too.
    requestAnimationFrame(() => {
      if (notice()) rule?.scrollIntoView({ block: "center" });
    });
    return { others, arrived };
  };
  /** The reason why nothing was saved stands in the bar. When nothing is open any more, there is no bar to hold it. */
  const notSaved = (error: Error): false => {
    if (form.dirty()) throw error;
    toast(error.message, { status: "bad" });
    return false;
  };
  /**
   * What the page does after a save that was refused because of the numbers, or whose outcome is not known, decided from
   * what is saved now, what was sent and what is still open. `error` is what came back, for the bar if something is
   * certainly not saved.
   */
  const settle = async (refused: boolean, sent: Draft, error: Error): Promise<Draft | false> => {
    const now = await takeOver(refused, sent).catch(() => null);
    if (!now) {
      // Refused, the request saved nothing. Without an answer nobody knows.
      if (refused) return notSaved(error);
      setUnanswered((earlier) => [...earlier, sent]);
      toast(t().saveUnsure, { status: "bad" });
      return false;
    }
    const reason = refused ? new Error(t().versionsChangedShort) : error;
    if (!form.dirty()) {
      // Everything typed here is saved. Only the numbers of somebody else need a word, and a token that was sent and
      // taken out of its field again: nobody knows whether it is saved, and there is nothing to save again.
      if (sent.token) toast(reason.message, { status: "bad" });
      else if (!now.others) savedNow();
      return draft.stored();
    }
    if (refused) throw reason;
    if (sent.token) {
      toast(t().saveUnsure, { status: "bad" });
      return false;
    }
    if (!now.arrived) throw reason;
    // Only the answer was lost. What is open was typed while the save ran, as after any other save.
    savedNow();
    return false;
  };
  const savedNow = () => {
    toast(t().saved2, { status: "ok" });
    refreshCurrentPath();
  };
  const save = async (next: Draft) => {
    const days = Number(next.activityRetentionDays);
    if (!Number.isInteger(days) || days < RETENTION.min || days > RETENTION.max) throw new Error(t().retentionInvalid);
    // Numbers nobody changed here are not sent, so they stay as they are saved, also while they cannot be read. Changed
    // ones go with the numbers this page showed: the server refuses them if somebody saved others meanwhile.
    const shown = draft.stored().versions;
    const kept =
      versionsKept() ||
      VERSION_RETENTION_FIELDS.every((field) => known().every((values) => values.versions[field] === next.versions[field]));
    const versions = kept ? null : typedVersions(next.versions);
    if (!versions && !kept) {
      const wrong = VERSION_RETENTION_FIELDS.find((field) => versionNumber(field, next.versions[field]) === null)!;
      throw new Error(`${versionLabel(wrong)}: ${versionError(wrong)}`);
    }
    const { token, versions: inputs, ...stored } = { ...next, activityRetentionDays: days };
    const numbers = versions ? { versions, versionsBefore: typedVersions(shown) } : {};
    let answered = false;
    saves++;
    try {
      const response = await apiClient.admin.configuration.$put({ json: { ...stored, ...numbers, ...(token ? { token } : {}) } });
      answered = true;
      await read(response, t().failed);
    } catch (error) {
      if (error instanceof AdminActionError && error.code === "versions_changed") return settle(true, tidy(next), error);
      // A refusal in the server's words saved nothing. Anything else may have come after the save.
      if (error instanceof AdminActionError && error.code && error.code !== "unavailable") return notSaved(error);
      return settle(false, tidy(next), answered && error instanceof Error ? error : new Error(t().noAnswer));
    }
    // the token is never shown again: the form goes back to empty
    const saved = { ...stored, activityRetentionDays: String(days), versions: versions ? versionInputs(versions) : inputs, token: "" };
    batch(() => {
      draft.saved(saved, next);
      setUnanswered([]);
      setOthersChanged(false);
    });
    // Only now it is known whether something typed while the save ran is still open, which the page keeps.
    savedNow();
    return saved;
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
                <Show when={notice()}>
                  {(said) => (
                    <p class={said().open ? "fa-rule-warn" : undefined}>
                      <Icon name={said().open ? "alert-triangle" : "info-circle"} /> {said().text}
                    </p>
                  )}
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
        <UnsavedBar draft={form} onSave={save} />
      </Pane>
    </AdminWorkspace>
  );
}
