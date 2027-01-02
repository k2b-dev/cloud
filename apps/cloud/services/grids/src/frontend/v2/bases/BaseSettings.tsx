import { ServiceAccounts } from "@k2b/cloud/access/v2";
import { reloadOnce } from "@k2b/cloud/browser/reload";
import { swapPage } from "@k2b/ssr/nav";
import { Canvas, createDraft, Dialog, Notice, Pane, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { batch, createSignal, Show } from "solid-js";
import type { BaseAccessEntry } from "../../../v2/access";
import type { RetentionSummary } from "../../../v2/retention-contracts";
import { exportFileName } from "../../../v2/transfer-contracts";
import GridsV2Frame, { OVERVIEW } from "../_frame/GridsV2Frame";
import type { BaseCode } from "../model";
import { type BaseSettingsTab, GRIDS_BASE, v2Paths } from "../paths";
import ExportTransferDialog from "../transfer/ExportTransferDialog";
import { type BaseLink, type BaseView, basesApi } from "./api";
import BaseHead from "./BaseHead";
import BaseSettingsDrawing, { type BaseIdentity } from "./BaseSettings.port";
import { editBaseAccess } from "./base-access";
import { frameBase } from "./frame-base";
import { type NamedHold, ReleaseHoldDialog, SetHoldDialog } from "./HoldDialogs";
import { BASE_COLORS, baseColor } from "./identity";
import { basesMessages } from "./messages";

export type BaseSettingsProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  tab: BaseSettingsTab;
  /** Who has access, as the server read it for the first picture. */
  entries: BaseAccessEntry[];
  /** What the base holds and its own budget; `null` while rsql cannot answer, and on the tab Zugriff. */
  storage: { used: number; limit: number | null; files: number } | null;
  /** What the base keeps and what holds it; `null` when it cannot be read, and on the tab Zugriff. */
  retention: RetentionSummary | null;
  /** The drafts past their table's period and how many a hold keeps; `null` when they cannot be counted, and on the tab Zugriff. */
  expired: { records: number; held: number } | null;
  /** The moment the server rendered and the viewer's time zone, for the day a hold was set. */
  now: string;
  timeZone: string;
  liveCursor?: string;
  /** The base's Code for the sidebar (`startBaseCode`); absent when the person does not see it. */
  code?: BaseCode;
};

/**
 * A base's settings in Grids v2 (mockup cloud-dev/grids-v2-gesamt v3, einstellungen.html): the head with the tabs
 * Allgemein and Zugriff, and under it the drawing `BaseSettings.port.tsx`. Allgemein changes the base's name, sign and
 * colour with the `UnsavedBar`, says what the base holds and keeps, and moves it to the trash; Zugriff lists who has
 * access, opens the shared access dialog and holds the section of the base's service accounts. Only who manages the
 * base changes either; the others read.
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
  // Who manages the base sees its own service accounts, its Code included, in their section, so the list leaves them out.
  const listed = () => (manages() ? entries().filter((entry) => !entry.ofBase) : entries());
  /** As many as the list has rows: it shows each account once, whatever number of entries it has. */
  const grants = () => new Set(listed().map(({ principal }) => JSON.stringify(principal))).size;
  /** The access dialog can change what the accounts of the base may do. A new number makes their section read them again. */
  const [accessRevision, setAccessRevision] = createSignal(0);
  /** A change of the access is saved, but the page could not read all of it again: it says so and offers the reload. */
  const [accessStale, setAccessStale] = createSignal(false);
  // what the base keeps, as the server read it; a hold set or released here changes it in place
  const [retention, setRetention] = createSignal(props.retention);
  const [expired, setExpired] = createSignal(props.expired);
  // After a hold changes, the summary and the review's count are read again in one read: which drafts a hold keeps is the
  // server's to say. Until the answer, the list shows the change; a count that cannot be read says so.
  // Reads can finish out of order: only the latest one's answer counts, a superseded one is dropped.
  let reads = 0;
  const reread = () => {
    const read = ++reads;
    return basesApi.retention(stored().id, words()).then(
      (facts) => {
        if (read !== reads) return;
        if (facts.summary) setRetention(facts.summary);
        setExpired(facts.expired);
      },
      () => {
        if (read === reads) setExpired(null);
      },
    );
  };
  const [exporting, setExporting] = createSignal(false);
  const [setting, setSetting] = createSignal(false);
  const [releasing, setReleasing] = createSignal<NamedHold>();
  /** A restore or schema change the page could not take a fresh read for: it says so and offers the reload. */
  const [changedElsewhere, setChangedElsewhere] = createSignal(false);
  const draft = createDraft(identity());
  const base = () => ({ ...stored(), ...identity() });
  const change = (key: keyof BaseIdentity, value: string) => {
    if (key !== "color") return draft.set(key, value);
    const color = BASE_COLORS.find((entry) => entry === value);
    if (color) draft.set("color", color);
  };

  const remove = async () => {
    const yes = await Dialog.confirm({
      title: t().deleteQuestion({ base: name() }),
      description: t().deleteDetail,
      confirm: t().delete,
      danger: true,
    });
    if (!yes) return;
    try {
      await basesApi.remove(stored().id, { failed: t().deleteFailed, needsManage: t().needsManage });
      void swapPage(GRIDS_BASE);
    } catch (failure) {
      toast(failure instanceof Error ? failure.message : t().deleteFailed, { status: "bad" });
    }
  };

  // Changes are collected in the dialog and saved together; the summary then reads what is stored. As for the holds, only
  // the latest read counts.
  let accessReads = 0;
  const editAccess = async () => {
    const id = stored().id;
    const wrote = await editBaseAccess({ base: { id, name: name() }, words: words() });
    if (!wrote) return;
    const read = ++accessReads;
    // Somebody can lower their own level in the dialog, so the page also reads what they still may do here. The change is
    // saved already, so each answer that arrives counts, and a missing one never looks like a change that failed.
    const [next, access] = await Promise.allSettled([basesApi.read(id, words()), basesApi.access(id, words())]);
    if (read !== accessReads) return;
    batch(() => {
      if (next.status === "fulfilled") setStored(next.value);
      if (access.status === "fulfilled") setEntries(access.value);
      setAccessStale(next.status === "rejected" || access.status === "rejected");
      setAccessRevision(read);
    });
  };

  return (
    <GridsV2Frame
      base={frameBase(base(), t().tables, props.code)}
      bases={props.bases}
      // the settings stand under the base's home: its entry "Übersicht" is the current one
      current={OVERVIEW}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              schemaChanges: true,
              refresh: async (signal, reason) => {
                // What the base holds and keeps is read by the server only (storage from rsql, retention by table): after
                // a restore or a schema change Allgemein takes a fresh page, unless a change of its own waits unsaved. An
                // open dialog holds that reload (`reloadOnce` offers it once the dialog closes); a second one in a short
                // time does not reload again but says so, and the page reads what it can.
                if (props.tab === "allgemein" && (reason === "restore" || reason === "schema") && !draft.dirty()) {
                  if (reloadOnce(`grids:settings:${stored().id}`)) return;
                  setChangedElsewhere(true);
                }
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
              grants={grants()}
            />
            <Show when={changedElsewhere()}>
              <Notice tone="warn" primary={{ label: t().reload, icon: "refresh", onClick: () => window.location.reload() }}>
                {t().changedElsewhere}
              </Notice>
            </Show>
            <Show when={accessStale()}>
              <Notice tone="warn" primary={{ label: t().reload, icon: "refresh", onClick: () => window.location.reload() }}>
                {t().accessStale}
              </Notice>
            </Show>
            <BaseSettingsDrawing
              tab={props.tab}
              manages={manages()}
              identity={draft.value()}
              onChange={change}
              storage={props.storage}
              retention={retention()}
              expired={expired()}
              reviewHref={v2Paths.expired(stored().id)}
              now={props.now}
              timeZone={props.timeZone}
              entries={listed()}
              grants={grants()}
              serviceAccounts={
                <Show when={manages()}>
                  <ServiceAccounts type="grids.base" id={props.base.id} revision={accessRevision()} />
                </Show>
              }
              onExport={() => setExporting(true)}
              onRemove={remove}
              onEditAccess={editAccess}
              onSetHold={() => setSetting(true)}
              onReleaseHold={setReleasing}
            />
          </div>
        </Canvas>
        <ExportTransferDialog
          baseId={stored().id}
          base={{
            name: stored().name,
            sign: { icon: stored().icon, color: baseColor(stored().color) },
            fileName: exportFileName(stored().name, props.now),
            bytes: props.storage?.used ?? null,
            tables: stored().tables.length,
            filesBytes: props.storage?.files ?? 0,
          }}
          open={exporting()}
          onOpenChange={setExporting}
        />
        <Show when={props.tab === "allgemein" && manages()}>
          <SetHoldDialog
            baseId={stored().id}
            tables={stored().tables}
            open={setting()}
            onOpenChange={setSetting}
            onSet={(hold, table) => {
              setRetention(
                (facts) =>
                  facts && {
                    ...facts,
                    holds: [...facts.holds, { id: hold.id, reason: hold.reason, table, since: hold.createdAt, by: t().you }],
                  },
              );
              toast(t().holdSet({ reason: hold.reason }), { status: "ok" });
              void reread();
            }}
          />
          <ReleaseHoldDialog
            baseId={stored().id}
            hold={releasing()}
            onClose={() => setReleasing(undefined)}
            onReleased={(hold) => {
              setRetention((facts) => facts && { ...facts, holds: facts.holds.filter((entry) => entry.id !== hold.id) });
              toast(t().released({ reason: hold.reason }), { status: "ok" });
              void reread();
            }}
          />
        </Show>
        <Show when={props.tab === "allgemein"}>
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
      </Pane>
    </GridsV2Frame>
  );
}
