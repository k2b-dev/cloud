import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, confirm, Dialog, Field, Input, Select, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { MachineStorage } from "../../machine-contracts";
import type { AdminLocation } from "../admin-location";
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
 * lived folded away in the settings. The storages screen draws the list and the open storage in its Canvas; this
 * gives it their state, their deeds and the two dialogs.
 */
export const createMachines = (props: {
  location: () => AdminLocation;
  storages: () => MachinesData["storages"];
  creating: () => boolean;
  onCreating: (open: boolean) => void;
}) => {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const open = () => (props.location().open ? props.storages().items.find((storage) => storage.id === props.location().open) : undefined);
  const levelWord = (level: string) => (level === "admin" ? t().levelAdmin : level === "write" ? t().levelWrite : t().levelRead);
  const stateWord = (state: string) => (state === "active" ? t().machineReady : t().machineSettingUp);
  type Change =
    | { kind: "create"; ownerId: string }
    | { kind: "grant"; id: string; principal: MachineGrant["principal"]; path: string; permission: Level };
  const change = mutation.create({
    mutation: async (input: Change, { abortSignal }) => {
      const options = { init: { signal: abortSignal } };
      if (input.kind === "create")
        await read(await endpoint.$post({ json: { ownerId: input.ownerId, area: "cloud" } }, options), t().failed);
      else if (input.kind === "grant")
        await read(
          await endpoint[":id"].grants.$post(
            { param: { id: input.id }, json: { principal: input.principal, path: input.path, permission: input.permission } },
            options,
          ),
          t().failed,
        );
      toast(t().done, { status: "ok" });
      refreshCurrentPath();
    },
  });
  const revocation = mutation.create({
    mutation: async (input: { id: string; accessId: string }, { abortSignal }) => {
      await read(await endpoint[":id"].grants[":accessId"].$delete({ param: input }, { init: { signal: abortSignal } }), t().failed);
      toast(t().done, { status: "ok" });
      refreshCurrentPath();
    },
  });
  const busy = () => change.loading() || revocation.loading();

  // a new storage: its owner, an agent or a standalone service account
  const [owner, setOwner] = createSignal<PickedPrincipal[]>([]);
  const create = async () => {
    if (busy()) return;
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
    if ((await change.mutate({ kind: "create", ownerId })) === "success") {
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
    if (busy()) return;
    const picked = who()[0];
    if (!picked) return;
    const principal = picked.principal;
    if (principal.type !== "user" && principal.type !== "group" && principal.type !== "service_account") return;
    // a Code account never manages: the level stops at write, as in every share dialog
    const permission = picked.display.serviceAccountKind === "code" && level() === "admin" ? "write" : level();
    const outcome = await change.mutate({ kind: "grant", id: storage.id, principal, path: path().trim(), permission });
    if (outcome === "success") {
      setGranting(false);
      setWho([]);
      setPath("");
      setLevel("read");
    }
  };
  const revoke = async (storage: MachineStorage, entry: MachineGrant) => {
    if (busy()) return;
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
    const outcome = await revocation.mutate({ id: storage.id, accessId: entry.id });
    // The row menu has no mutation binding. Its failure still gets the same retryable feedback.
    if (outcome === "error") toast(revocation.error()?.message || t().failed, { status: "bad", retry: () => void revoke(storage, entry) });
  };
  const Dialogs = () => (
    <>
      <Show when={open()}>
        {(storage) => (
          <Dialog
            title={t().grantAccess}
            open={granting()}
            onOpenChange={(next) => !next && !busy() && setGranting(false)}
            foot={
              <>
                <Button disabled={busy()} onClick={() => setGranting(false)}>
                  {t().cancel}
                </Button>
                <Button
                  variant="primary"
                  mutation={change}
                  failed={(error) => error.message}
                  disabled={who().length === 0}
                  action={() => grant(storage())}
                >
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
        )}
      </Show>
      <Dialog
        title={t().newMachineStorageTitle}
        open={props.creating()}
        onOpenChange={(next) => !next && !busy() && props.onCreating(false)}
        foot={
          <>
            <Button disabled={busy()} onClick={() => props.onCreating(false)}>
              {t().cancel}
            </Button>
            <Button variant="primary" mutation={change} failed={(error) => error.message} disabled={owner().length === 0} action={create}>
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
  return { open, levelWord, stateWord, busy, revoke, startGrant: () => setGranting(true), Dialogs };
};
