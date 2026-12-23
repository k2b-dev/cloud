import type { GrantableLevel, ResourceApiKey } from "@k2b/cloud/access/ui";
import { createAccessEditor, ResourceApiKeys } from "@k2b/cloud/access/v2";
import type { Principal } from "@k2b/cloud/contracts";
import type { Settings } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import type { AccessEntry } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { PortEdge, PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

/** Object keys have their own tab; every other grant, agents included, belongs to who may use the space. */
const visibleEntries = (entries: AccessEntry[]) => entries.filter((entry) => entry.serviceAccountKind !== "resource_bound");

export function createSpaceAccess(props: { spaceId: string; spaceName: string; accessEntries: AccessEntry[]; settings: Settings }) {
  const m = useSpaceMessages();
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const options = { init: { signal: controller.signal } };
  const grantAccess = async (principal: Principal, permission: GrantableLevel) => {
    const res = await apiClient[":id"].access.$post({ param: { id: props.spaceId }, json: { principal, permission } }, options);
    if (!res.ok) throw new Error(await readErrorMessage(res, m.grantAccessFailed));

    return await res.json();
  };
  const updateAccess = async (accessId: string, permission: GrantableLevel) => {
    const res = await apiClient[":id"].access[":accessId"].$patch(
      { param: { id: props.spaceId, accessId }, json: { permission } },
      options,
    );
    if (!res.ok) throw new Error(await readErrorMessage(res, m.updatePermissionFailed));
  };
  const revokeAccess = async (accessId: string) => {
    const res = await apiClient[":id"].access[":accessId"].$delete({ param: { id: props.spaceId, accessId } }, options);
    if (!res.ok) throw new Error(await readErrorMessage(res, m.revokeAccessFailed));
  };

  const Editor = createAccessEditor(
    {
      target: { type: "spaces.space", id: props.spaceId },
      resourceName: props.spaceName,
      get initialEntries() {
        return visibleEntries(props.accessEntries);
      },
      loadEntries: async (signal) => {
        const response = await apiClient[":id"].access.$get({ param: { id: props.spaceId } }, { init: { signal } });
        if (!response.ok) throw new Error(await readErrorMessage(response, m.loadAccessFailed));
        return visibleEntries(await response.json());
      },
      grantAccess,
      updateAccess,
      revokeAccess,
    },
    props.settings,
  );
  return () => (
    <PortSection id="access" title={m.peopleAndGroups} description={m.accessDescription}>
      <PortEdge label={m.peopleAndGroups}>
        <Editor />
      </PortEdge>
    </PortSection>
  );
}

export function ApiKeysSection(props: { spaceId: string; apiKeys: ResourceApiKey[]; settings: Settings; disabled: boolean }) {
  const m = useSpaceMessages();
  return (
    <ResourceApiKeys
      id="api-keys"
      settings={props.settings}
      disabled={props.disabled}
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
