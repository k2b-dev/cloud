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
  const createRevocation = () =>
    mutation.create({
      onError: (error, _context, run) => toast(error.message, { status: "bad", retry: run.retry }),
      mutation: async (input: { id: string; accessId: string }, { abortSignal }) => {
        await read(await endpoint[":id"].grants[":accessId"].$delete({ param: input }, { init: { signal: abortSignal } }), t().failed);
        toast(t().done, { status: "ok" });
        refreshCurrentPath();
      },
    });
  const revocations = new Map<string, ReturnType<typeof createRevocation>>();
  const revocationFor = (id: string, accessId: string) => {
    const key = `${id}/${accessId}`;
    let revocation = revocations.get(key);
    if (!revocation) {
      revocation = createRevocation();
      revocations.set(key, revocation);
    }
    return revocation;
  };
  // Form state and its mutation belong to one open dialog; Retry reads that draft.
  const [granting, setGranting] = createSignal<string>();
  const GrantDialog = (dialog: { storageId: string }) => {
    const [who, setWho] = createSignal<PickedPrincipal[]>([]);
    const [path, setPath] = createSignal("");
    const [level, setLevel] = createSignal<Level>("read");
    const grant = mutation.create({
      mutation: async (_: void, { abortSignal }) => {
        const id = dialog.storageId;
        const picked = who()[0];
        if (!id || !picked) throw new Error(t().failed);
        const principal = picked.principal;
        if (principal.type !== "user" && principal.type !== "group" && principal.type !== "service_account") throw new Error(t().failed);
        // A Code account never manages: the same ceiling as the initial form submission.
        const permission = picked.display.serviceAccountKind === "code" && level() === "admin" ? "write" : level();
        await read(
          await endpoint[":id"].grants.$post(
            { param: { id }, json: { principal, path: path().trim(), permission } },
            { init: { signal: abortSignal } },
          ),
          t().failed,
        );
        setGranting(undefined);
        setWho([]);
        setPath("");
        setLevel("read");
        toast(t().done, { status: "ok" });
        refreshCurrentPath();
      },
    });
    return (
      <Dialog
        title={t().grantAccess}
        open
        onOpenChange={(next) => !next && !grant.loading() && setGranting(undefined)}
        foot={
          <>
            <Button disabled={grant.loading()} onClick={() => setGranting(undefined)}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              mutation={grant}
              failed={(error) => error.message}
              disabled={who().length === 0}
              action={() => grant.mutate()}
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
          target={{ type: "filesv2.storage", id: dialog.storageId }}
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
    );
  };
  const CreateDialog = () => {
    const [owner, setOwner] = createSignal<PickedPrincipal[]>([]);
    const creation = mutation.create({
      mutation: async (_: void, { abortSignal }) => {
        const picked = owner()[0];
        if (
          !picked ||
          picked.principal.type !== "service_account" ||
          !["agent", "standalone"].includes(picked.display.serviceAccountKind ?? "")
        )
          throw new Error(t().wrongOwner);
        await read(
          await endpoint.$post({ json: { ownerId: picked.principal.serviceAccountId, area: "cloud" } }, { init: { signal: abortSignal } }),
          t().failed,
        );
        setOwner([]);
        props.onCreating(false);
        toast(t().done, { status: "ok" });
        refreshCurrentPath();
      },
    });
    return (
      <Dialog
        title={t().newMachineStorageTitle}
        open
        onOpenChange={(next) => !next && !creation.loading() && props.onCreating(false)}
        foot={
          <>
            <Button disabled={creation.loading()} onClick={() => props.onCreating(false)}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              mutation={creation}
              failed={(error) => error.message}
              disabled={owner().length === 0}
              action={() => creation.mutate()}
            >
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
    );
  };
  const revoke = async (storage: MachineStorage, entry: MachineGrant) => {
    const revocation = revocationFor(storage.id, entry.id);
    if (revocation.loading()) return;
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
    await revocation.mutate({ id: storage.id, accessId: entry.id });
  };
  const Dialogs = () => (
    <>
      <Show when={granting()} keyed>
        {(storageId) => <GrantDialog storageId={storageId} />}
      </Show>
      <Show when={props.creating()}>
        <CreateDialog />
      </Show>
    </>
  );
  return {
    open,
    levelWord,
    stateWord,
    revoking: (id: string, accessId: string) => revocationFor(id, accessId).loading(),
    revoke,
    startGrant: () => setGranting(open()?.id),
    Dialogs,
  };
};
