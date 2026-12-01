import { AccessSummary, openAccessDialog } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { icons as iconCatalogue } from "@k2b/cloud/shared";
import { Canvas, createDraft, DangerZone, Dialog, Field, Input, Pane, Section, Select, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { type BaseSettingsTab, GRIDS_V2_BASE } from "../paths";
import { type BaseLevel, type BaseLink, type BaseView, basesApi } from "./api";
import BaseHead from "./BaseHead";
import { frameBase } from "./frame-base";
import { BASE_COLORS, baseColor } from "./identity";
import { basesMessages } from "./messages";

export type BaseSettingsProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  tab: BaseSettingsTab;
  /** Who has access, as the server read it for the first picture. */
  entries: AccessEntry[];
  liveCursor?: string;
};

/**
 * A base's settings in Grids v2: the head of mockup v20 (part 8 B) with the tabs Allgemein and Zugriff, on the stored
 * base of slice 4. Allgemein renames the base with the `UnsavedBar` and deletes it in the `DangerZone`; Zugriff shows
 * who has access and opens the shared access dialog. Only who manages the base changes either; the others read.
 */
export default function BaseSettings(props: BaseSettingsProps) {
  const [stored, setStored] = createSignal(props.base);
  const locale = useLocale();
  const toast = useToast();
  const t = () => basesMessages.resolve([locale()]).t;
  const words = () => ({ failed: t().accessFailed, needsManage: t().needsManage });
  const manages = () => stored().permission === "admin";
  // what is stored of the base's identity: the head, the sidebar and the switcher follow a save
  const [identity, setIdentity] = createSignal({ name: stored().name, icon: stored().icon, color: stored().color });
  const name = () => identity().name;
  const [entries, setEntries] = createSignal(props.entries);
  const draft = createDraft(identity());
  const base = () => ({ ...stored(), ...identity() });
  /** Cloud's icon catalogue, the set the server accepts; it keeps the Tabler name without "ti ti-". */
  const icons = iconCatalogue.ICON_OPTIONS.map((option) => ({ value: option.id.replace(/^ti ti-/, ""), label: option.label }));

  const remove = async () => {
    const yes = await Dialog.confirm({ title: t().deleteQuestion({ base: name() }), description: t().deleteDetail, confirm: t().delete });
    if (!yes) return;
    try {
      await basesApi.remove(stored().id, { failed: t().deleteFailed, needsManage: t().needsManage });
      location.assign(GRIDS_V2_BASE);
    } catch (failure) {
      toast(failure instanceof Error ? failure.message : t().deleteFailed, { status: "bad" });
    }
  };

  // Changes are collected in the dialog and saved together; the summary then reads what is stored.
  let wrote = false;
  const editAccess = async () => {
    wrote = false;
    const id = stored().id;
    const level = (permission: string): BaseLevel => (permission === "admin" || permission === "write" ? permission : "read");
    await openAccessDialog({
      // v2 bases declare no resource type of their own yet: until they do, Core's lookup of Code accounts finds none here
      target: { type: "grids.v2_base", id },
      resourceName: name(),
      initialEntries: entries(),
      allowedLevels: ["read", "write", "admin"],
      allowPublic: false,
      grantAccess: async (principal: Principal, permission) => {
        const entry = await basesApi.grant(id, principal, level(permission), words());
        wrote = true;
        return entry;
      },
      updateAccess: async (accessId, permission) => {
        await basesApi.update(id, accessId, level(permission), words());
        wrote = true;
      },
      revokeAccess: async (accessId) => {
        await basesApi.revoke(id, accessId, words());
        wrote = true;
      },
    });
    // a failed read keeps the old summary and says so; the next opening starts from the stored list again
    if (wrote) await basesApi.access(id, words()).then(setEntries, (failure: Error) => toast(failure.message, { status: "bad" }));
  };

  return (
    <GridsV2Frame
      base={frameBase(base(), t().tables)}
      bases={props.bases}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              schemaChanges: true,
              refresh: async (signal) => {
                const next = await basesApi.read(stored().id, words(), { signal });
                const nextIdentity = { name: next.name, icon: next.icon, color: next.color };
                draft.saved(nextIdentity, draft.stored());
                setStored(next);
                setIdentity(nextIdentity);
              },
            }
      }
    >
      <Pane label={t().settingsOf({ base: name() })}>
        <Canvas label={t().settingsOf({ base: name() })}>
          <div class="gv-cfg" data-kind="base">
            <BaseHead
              locale={locale()}
              base={{ ...base(), color: baseColor(base().color), tables: stored().tables.length }}
              tab={props.tab}
              grants={entries().length}
            />
          </div>
        </Canvas>
        <Show when={props.tab === "allgemein"}>
          <Section icon="database" title={t().base}>
            <Field
              label={t().name}
              hint={manages() ? undefined : t().nameHint}
              error={draft.value().name.trim() ? undefined : t().nameMissing}
              required
            >
              <Input value={draft.value().name} maxLength={200} disabled={!manages()} onInput={(text) => draft.set("name", text)} />
            </Field>
            {/* the base's sign in its head, the sidebar and the switcher */}
            <Field label={t().icon}>
              <Select
                options={
                  icons.some((icon) => icon.value === draft.value().icon)
                    ? icons
                    : [{ value: draft.value().icon, label: draft.value().icon }, ...icons]
                }
                value={draft.value().icon}
                disabled={!manages()}
                onChange={(icon) => draft.set("icon", icon)}
              />
            </Field>
            <Field label={t().color}>
              <Select
                options={BASE_COLORS.map((color) => ({ value: color, label: t().colorName({ color }) }))}
                value={draft.value().color}
                disabled={!manages()}
                onChange={(choice) => {
                  const color = BASE_COLORS.find((entry) => entry === choice);
                  if (color) draft.set("color", color);
                }}
              />
            </Field>
          </Section>
          <Show when={manages()}>
            <Section title={t().dangerZone}>
              <DangerZone
                label={t().dangerZone}
                items={[
                  {
                    title: t().deleteBase,
                    text: t().deleteText({ tables: stored().tables.length }),
                    action: { label: t().deleteBase, icon: "trash", onClick: remove },
                  },
                ]}
              />
            </Section>
          </Show>
          <UnsavedBar
            draft={draft}
            onSave={async (value) => {
              if (!value.name.trim()) throw new Error(t().nameMissing);
              const changed = await basesApi.change(
                stored().id,
                { ...value, name: value.name.trim() },
                { failed: t().saveFailed, needsManage: t().needsManage },
              );
              const saved = { name: changed.name, icon: changed.icon, color: changed.color };
              setIdentity(saved);
              return saved;
            }}
          />
        </Show>
        <Show when={props.tab === "zugriff"}>
          <Section
            icon="lock-access"
            title={t().whoHasAccess}
            summary={manages() ? t().accessSummary : t().onlyManagers}
            actions={manages() ? [{ label: t().editAccess, icon: "lock-access", onClick: editAccess }] : undefined}
          >
            <AccessSummary entries={entries()} allowAuthenticated />
          </Section>
        </Show>
      </Pane>
    </GridsV2Frame>
  );
}
