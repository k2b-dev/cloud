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
import { createEffect, createSignal, on, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { Area, Availability, Configuration, PublicConfiguration, RootSummary } from "../../contracts";
import { read } from "./actions";
import { Disclosure, SettingRow, State } from "./drawing";
import { filesAdminMessages } from "./messages";

export type SettingsData = {
  configuration: PublicConfiguration;
  availability: Availability;
  /** The Cloud root as Filegate answered for it; none when it did not answer. */
  root: RootSummary | null;
  issue: string | null;
};

/** The form's values: every stored key, the token only when typed (empty keeps the stored one). */
type Draft = Configuration & { token: string };
const RETENTION = { min: 30, max: 3650 } as const;

const draftOf = (configuration: PublicConfiguration): Draft => ({
  url: configuration.url,
  cloud: { ...configuration.cloud },
  freeipa: { ...configuration.freeipa },
  collabora: { ...configuration.collabora },
  activityRetentionDays: configuration.activityRetentionDays,
  token: "",
});

/**
 * Einstellungen: rows with the name and one hint on the left and the control at a fixed width on the right, in the
 * sections Filegate (with its connection state), Cloud storages, FreeIPA storages, Collabora Online and Activity. The
 * paths and the internal addresses fold away with their current values as a short line. A change shows the floating
 * bar; a configuration that cannot be read says so on top with "Konfiguration zurücksetzen". Ported from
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
  const [retention, setRetention] = createSignal(String(props.configuration.activityRetentionDays));
  // Discard and save put the stored number back into the field; typing keeps what was typed
  createEffect(
    on(
      () => value().activityRetentionDays,
      (days) => {
        if (Number(retention()) !== days) setRetention(String(days));
      },
      { defer: true },
    ),
  );
  const save = async (next: Draft) => {
    const days = Number(retention());
    if (!Number.isInteger(days) || days < RETENTION.min || days > RETENTION.max) throw new Error(t().retentionInvalid);
    const { token, ...stored } = { ...next, activityRetentionDays: days };
    await read(await apiClient.admin.configuration.$put({ json: { ...stored, ...(token ? { token } : {}) } }), t().failed);
    toast(t().saved2, { status: "ok" });
    refreshCurrentPath();
    // the token is never shown again: the form goes back to empty
    return { ...stored, token: "" };
  };
  const [resetting, setResetting] = createSignal(false);
  const reset = async () => {
    if (
      resetting() ||
      !(await confirm({
        title: t().resetQuestion,
        description: t().resetText,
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
                      value={retention()}
                      onInput={(next) => {
                        setRetention(next);
                        const days = Number(next);
                        if (Number.isInteger(days)) draft.set("activityRetentionDays", days);
                      }}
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
