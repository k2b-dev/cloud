import { accessMemberEntries, type GrantableLevel, type ResourceApiKey } from "@k2b/cloud/access/ui";
import { openAccessDialog, ResourceApiKeys } from "@k2b/cloud/access/v2";
import type { Principal } from "@k2b/cloud/contracts";
import { useLocale } from "@k2b/ui";
import { Button, Row, useToast } from "@k2b/ui/v2";
import { createComputed, createSignal, For, on, onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import type { AccessEntry } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

/** Object keys have their own tab; every other grant, agents included, belongs to who may use the space. */
const visibleEntries = (entries: AccessEntry[]) => entries.filter((entry) => entry.serviceAccountKind !== "resource_bound");

export function PermissionsSection(props: {
  spaceId: string;
  spaceName: string;
  accessEntries: AccessEntry[];
  onWorkspaceChange?: () => void;
}) {
  const m = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const [entries, setEntries] = createSignal(visibleEntries(props.accessEntries));
  // A refreshed settings context replaces the list.
  createComputed(
    on(
      () => props.accessEntries,
      (next) => setEntries(visibleEntries(next)),
      { defer: true },
    ),
  );
  // A plain guard, not a loading state: a disabled button could not take focus back when the dialog closes.
  let running = false;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  // Set by every saved change, also when a later one fails and the person discards the rest.
  let wrote = false;
  // The list missed a saved change; the next edit reads it first, so the dialog never starts from an old list.
  let stale = false;
  const grantAccess = async (principal: Principal, permission: GrantableLevel) => {
    const res = await apiClient[":id"].access.$post({ param: { id: props.spaceId }, json: { principal, permission } });
    if (!res.ok) throw new Error(await readErrorMessage(res, m.grantAccessFailed));
    wrote = true;
    return await res.json();
  };
  const updateAccess = async (accessId: string, permission: GrantableLevel) => {
    const res = await apiClient[":id"].access[":accessId"].$patch({ param: { id: props.spaceId, accessId }, json: { permission } });
    if (!res.ok) throw new Error(await readErrorMessage(res, m.updatePermissionFailed));
    wrote = true;
  };
  const revokeAccess = async (accessId: string) => {
    const res = await apiClient[":id"].access[":accessId"].$delete({ param: { id: props.spaceId, accessId } });
    if (!res.ok) throw new Error(await readErrorMessage(res, m.revokeAccessFailed));
    wrote = true;
  };
  const reload = async () => {
    const res = await apiClient[":id"].access.$get({ param: { id: props.spaceId } });
    if (!res.ok) throw new Error(await readErrorMessage(res, m.loadPermissionsFailed));
    setEntries(visibleEntries(await res.json()));
    stale = false;
  };
  // Changes are collected in the dialog and saved together; the list here shows what is stored.
  const edit = async () => {
    if (stale) await reload();
    wrote = false;
    await openAccessDialog({
      target: { type: "spaces.space", id: props.spaceId },
      resourceName: props.spaceName,
      subtitle: m.accessDialogSubtitle,
      initialEntries: entries(),
      grantAccess,
      updateAccess,
      revokeAccess,
    });
    if (!wrote || disposed) return;
    stale = true;
    props.onWorkspaceChange?.();
    await reload();
  };
  const run = () => {
    if (running) return;
    running = true;
    edit()
      .catch((error: Error) => {
        // A closed settings panel says nothing over the page the person moved on to.
        if (!disposed) toast(error.message, { status: "bad" });
      })
      .finally(() => {
        running = false;
      });
  };
  return (
    <PortSection
      id="access"
      title={m.peopleAndGroups}
      description={m.accessDescription}
      action={
        <Button icon="lock-access" onClick={run}>
          {m.editAccess}
        </Button>
      }
    >
      <For each={accessMemberEntries(entries(), { locale: locale() })}>
        {(entry) =>
          entry.kind === "person" ? (
            <Row avatar={{ name: entry.name, image: entry.src ?? undefined }} lines={[entry.name, entry.role]} />
          ) : (
            <Row icon={entry.kind === "group" ? "users" : entry.kind === "service" ? "robot" : "world"} lines={[entry.name, entry.role]} />
          )
        }
      </For>
    </PortSection>
  );
}

export function ApiKeysSection(props: { spaceId: string; apiKeys: ResourceApiKey[] }) {
  const m = useSpaceMessages();
  return (
    // The platform's v2 key list is a Section of its own (create, show once, revoke); the v1 list inside a Section drew
    // its line 9 px over the Section's end line.
    // k2b-cloud gap: the v2 list takes no `id` yet (packages/cloud/src/access/ResourceApiKeysV2.tsx:127); an optional `id`
    // comes in its own packages/cloud PR. Until it lands, `?tab=api-keys` opens Integrations at its top.
    <ResourceApiKeys
      title={m.apiKeys}
      description={m.apiKeysDescription}
      initialKeys={props.apiKeys}
      createKey={async (input) => {
        const res = await apiClient[":id"]["api-keys"].$post({
          param: { id: props.spaceId },
          json: input,
        });
        if (!res.ok) throw new Error(await readErrorMessage(res, m.createApiKeyFailed));
        return (await res.json()) as { credential: ResourceApiKey; token: string };
      }}
      revokeKey={async (credentialId) => {
        const res = await apiClient[":id"]["api-keys"][":credentialId"].$delete({
          param: { id: props.spaceId, credentialId },
        });
        if (!res.ok) throw new Error(await readErrorMessage(res, m.revokeApiKeyFailed));
      }}
    />
  );
}
