import type { GrantableLevel } from "@k2b/cloud/access/ui";
import { createAccessEditor } from "@k2b/cloud/access/v2";
import type { Principal } from "@k2b/cloud/contracts";
import type { Settings } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import type { AccessEntry } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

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
      ownAccounts: true,
      get initialEntries() {
        return props.accessEntries;
      },
      loadEntries: async (signal) => {
        // The accounts of the Space itself stand under "Service accounts".
        const response = await apiClient[":id"].access.$get(
          { param: { id: props.spaceId }, query: { ownAccounts: "false" } },
          { init: { signal } },
        );
        if (!response.ok) throw new Error(await readErrorMessage(response, m.loadAccessFailed));
        return response.json();
      },
      grantAccess,
      updateAccess,
      revokeAccess,
    },
    props.settings,
  );
  return () => (
    <PortSection id="access" title={m.peopleAndGroups} description={m.accessDescription} edge>
      <Editor />
    </PortSection>
  );
}
