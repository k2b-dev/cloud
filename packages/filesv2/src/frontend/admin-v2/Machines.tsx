import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Button, confirm, Dialog, Field, Icon, Input, Menu, Select, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { MachineStorage } from "../../machine-contracts";
import { type AdminLocation, adminHref } from "../admin-location";
import { read } from "./actions";
import { filesAdminMessages } from "./messages";

/** A path permission of a machine storage, as the admin API answers it. */
export type MachineGrant = {
  id: string;
  principal: { type: "user"; userId: string } | { type: "group"; groupId: string } | { type: "service_account"; serviceAccountId: string };
  permission: string;
  path: string;
  displayName?: string;
  serviceAccountKind?: string;
};

export type MachinesData = {
  storages: { items: MachineStorage[]; next: string | null };
  /** The open storage's permissions, read by the server with the page. */
  grants?: { items: MachineGrant[]; next: string | null };
};

type Level = "read" | "write" | "admin";
const endpoint = apiClient.admin["machine-storage"];

/**
 * Ablagen › Maschinen: storages of agents and standalone service accounts, each with its state; one open beside the
 * list with its folder permissions (who, which path, which level), "Zugriff erteilen" and a revoke per permission.
 * "+ Maschinenablage" in the head makes a new one. Ported from cloud-dev/files-admin-v2 v2 (screen 05); before, this
 * lived folded away in the settings.
 */
export default function Machines(
  props: MachinesData & { location: AdminLocation; creating: boolean; onCreating: (open: boolean) => void },
) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const href = (patch: Partial<AdminLocation>) => adminHref(props.location, patch);
  const open = () => (props.location.open ? props.storages.items.find((storage) => storage.id === props.location.open) : undefined);
  const levelWord = (level: string) => (level === "admin" ? t().levelAdmin : level === "write" ? t().levelWrite : t().levelRead);
  const stateWord = (state: string) => (state === "active" ? t().machineReady : t().machineSettingUp);
  const [busy, setBusy] = createSignal(false);
  const run = async (deed: () => Promise<unknown>) => {
    if (busy()) return false;
    setBusy(true);
    try {
      await deed();
      toast(t().done, { status: "ok" });
      refreshCurrentPath();
      return true;
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().failed, { status: "bad" });
      return false;
    } finally {
      setBusy(false);
    }
  };

  // a new storage: its owner, an agent or a standalone service account
  const [owner, setOwner] = createSignal<PickedPrincipal[]>([]);
  const create = async () => {
    const picked = owner()[0];
    if (
      !picked ||
      picked.principal.type !== "service_account" ||
      !["agent", "standalone"].includes(picked.display.serviceAccountKind ?? "")
    ) {
      toast(t().wrongOwner, { status: "bad" });
      return;
    }
    const ownerId = picked.principal.serviceAccountId;
    if (await run(async () => read(await endpoint.$post({ json: { ownerId, area: "cloud" } }), t().failed))) {
      setOwner([]);
      props.onCreating(false);
    }
  };

  // a permission on a path of the open storage
  const [granting, setGranting] = createSignal(false);
  const [who, setWho] = createSignal<PickedPrincipal[]>([]);
  const [path, setPath] = createSignal("");
  const [level, setLevel] = createSignal<Level>("read");
  const grant = async (storage: MachineStorage) => {
    const picked = who()[0];
    if (!picked) return;
    const principal = picked.principal;
    if (principal.type !== "user" && principal.type !== "group" && principal.type !== "service_account") return;
    // a Code account never manages: the level stops at write, as in every share dialog
    const permission = picked.display.serviceAccountKind === "code" && level() === "admin" ? "write" : level();
    const done = await run(async () =>
      read(
        await endpoint[":id"].grants.$post({ param: { id: storage.id }, json: { principal, path: path().trim(), permission } }),
        t().failed,
      ),
    );
    if (done) {
      setGranting(false);
      setWho([]);
      setPath("");
      setLevel("read");
    }
  };
  const revoke = async (storage: MachineStorage, entry: MachineGrant) => {
    const name = entry.displayName ?? t().unknownAccount;
    if (
      !(await confirm({
        title: t().revokeGrantQuestion({ name }),
        description: entry.path || "/",
        confirm: t().revokeGrant,
        cancel: t().cancel,
      }))
    )
      return;
    await run(async () =>
      read(await endpoint[":id"].grants[":accessId"].$delete({ param: { id: storage.id, accessId: entry.id } }), t().failed),
    );
  };
  const grantSign = (entry: MachineGrant) => (
    <span class="fa-sign" data-kind={entry.principal.type === "service_account" ? "bot" : undefined} aria-hidden="true">
      <Icon name={entry.principal.type === "service_account" ? "robot" : entry.principal.type === "group" ? "users" : "user"} />
    </span>
  );

  return (
    <>
      <Show
        when={props.storages.items.length > 0}
        fallback={
          <div class="fa-empty">
            <span class="fa-ic">
              <Icon name="robot" />
            </span>
            <div class="fa-t1">{t().machinesEmpty}</div>
            <div class="fa-t2">{t().machinesEmptyText}</div>
          </div>
        }
      >
        <div class="fa-split" data-single={open() ? undefined : ""}>
          <div class="fa-lst">
            <table class="fa-t" data-rows="">
              <thead>
                <tr>
                  <th>{t().machineStorage}</th>
                  <th>{t().machineState}</th>
                </tr>
              </thead>
              <tbody>
                <For each={props.storages.items}>
                  {(storage) => (
                    <tr data-sel={storage.id === props.location.open ? "" : undefined}>
                      <td data-fit="">
                        <div class="fa-cell">
                          <span class="fa-sign" data-kind="bot" aria-hidden="true">
                            <Icon name="robot" />
                          </span>
                          <a
                            class="fa-open fa-ttl fa-trunc"
                            href={href({ open: storage.id })}
                            aria-current={storage.id === props.location.open ? "true" : undefined}
                          >
                            {t().storageOf({ owner: storage.owner.name })}
                          </a>
                        </div>
                      </td>
                      <td>
                        <span class="fa-state" data-tone={storage.state === "active" ? "quiet" : "run"}>
                          {stateWord(storage.state)}
                        </span>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <For each={props.storages.items}>
              {(storage) => (
                <a class="fa-prow" href={href({ open: storage.id })}>
                  <span class="fa-sign" data-kind="bot" aria-hidden="true">
                    <Icon name="robot" />
                  </span>
                  <div class="fa-pb">
                    <div class="fa-l1">{t().storageOf({ owner: storage.owner.name })}</div>
                    <div class="fa-l2">{stateWord(storage.state)}</div>
                  </div>
                </a>
              )}
            </For>
            <Show when={props.location.after || props.storages.next}>
              <div class="fa-lfoot">
                <Show when={props.location.after}>
                  <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                </Show>
                <Show when={props.storages.next}>
                  {(next) => <Button href={href({ after: next(), open: undefined })}>{t().more}</Button>}
                </Show>
              </div>
            </Show>
          </div>
          <Show when={open()}>
            {(storage) => (
              <aside class="fa-det" aria-label={t().storageOf({ owner: storage().owner.name })}>
                <div class="fa-rhead">
                  <a class="fa-pback" href={href({ open: undefined })}>
                    <Icon name="chevron-left" />
                    {t().machines}
                  </a>
                  <div class="fa-nm">
                    <span class="fa-mk" data-kind="bot" aria-hidden="true">
                      <Icon name="robot" />
                    </span>
                    <div class="fa-trunc">
                      <h1>{t().storageOf({ owner: storage().owner.name })}</h1>
                      <div class="fa-meta">{t().ownerLine({ owner: storage().owner.name })}</div>
                    </div>
                    <div class="fa-x">
                      <Button variant="ghost" icon="x" label={t().close} href={href({ open: undefined })} />
                    </div>
                  </div>
                  <p class="fa-hint fa-small">{t().ownershipNoAccess}</p>
                </div>
                <div class="fa-dsec">
                  <h2>
                    {t().folderGrants} <span class="fa-c">{props.grants?.items.length ?? 0}</span>
                    <span class="fa-end">
                      <Button variant="text" icon="plus" disabled={busy()} onClick={() => setGranting(true)}>
                        {t().grantAccess}
                      </Button>
                    </span>
                  </h2>
                  <Show when={(props.grants?.items.length ?? 0) > 0} fallback={<p class="fa-hint">{t().noGrants}</p>}>
                    <For each={props.grants?.items ?? []}>
                      {(entry) => (
                        <div class="fa-grow">
                          {grantSign(entry)}
                          <span class="fa-trunc">{entry.displayName ?? t().unknownAccount}</span>
                          <code class="fa-muted">{entry.path ? `/${entry.path}` : "/"}</code>
                          <span class="fa-lv">{levelWord(entry.permission)}</span>
                          <span class="fa-dots">
                            <Menu
                              label={t().actionsFor({ name: entry.displayName ?? t().unknownAccount })}
                              items={[{ label: t().revokeGrant, icon: "x", danger: true, onClick: () => void revoke(storage(), entry) }]}
                            />
                          </span>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
                <div class="fa-dsec">
                  <p class="fa-hint fa-small">{t().grantHint}</p>
                </div>
                <Dialog
                  title={t().grantAccess}
                  open={granting()}
                  onOpenChange={(next) => !next && !busy() && setGranting(false)}
                  foot={
                    <>
                      <Button disabled={busy()} onClick={() => setGranting(false)}>
                        {t().cancel}
                      </Button>
                      <Button variant="primary" busy={busy()} disabled={who().length === 0} onClick={() => void grant(storage())}>
                        {t().grantAccess}
                      </Button>
                    </>
                  }
                >
                  <PrincipalPicker
                    label={t().who}
                    single
                    value={who()}
                    onChange={setWho}
                    target={{ type: "filesv2.storage", id: storage().id }}
                    allowPublic={false}
                    allowAuthenticated={false}
                    allowServiceAccounts={true}
                  />
                  <Field label={t().relativePath} hint={t().relativePathHint} optional="optional">
                    <Input value={path()} onInput={setPath} spellcheck={false} placeholder="/" />
                  </Field>
                  <Field label={t().level}>
                    <Select
                      options={[
                        { value: "read", label: t().levelRead },
                        { value: "write", label: t().levelWrite },
                        { value: "admin", label: t().levelAdmin },
                      ]}
                      value={level()}
                      onChange={(next) => setLevel(next === "admin" || next === "write" ? next : "read")}
                    />
                  </Field>
                </Dialog>
              </aside>
            )}
          </Show>
        </div>
      </Show>
      <Dialog
        title={t().newMachineStorageTitle}
        open={props.creating}
        onOpenChange={(next) => !next && !busy() && props.onCreating(false)}
        foot={
          <>
            <Button disabled={busy()} onClick={() => props.onCreating(false)}>
              {t().cancel}
            </Button>
            <Button variant="primary" busy={busy()} disabled={owner().length === 0} onClick={() => void create()}>
              {t().createStorage}
            </Button>
          </>
        }
      >
        <PrincipalPicker
          label={t().owner2}
          single
          value={owner()}
          onChange={setOwner}
          // only an agent or a standalone service account can own a machine storage (the API refuses every other owner)
          serviceAccountKinds={["standalone", "agent"]}
          allowPublic={false}
          allowAuthenticated={false}
          allowServiceAccounts={true}
        />
        <Text muted>{t().ownerHint}</Text>
      </Dialog>
    </>
  );
}
