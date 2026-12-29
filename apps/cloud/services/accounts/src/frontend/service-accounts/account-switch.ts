import { coreClient } from "@k2b/cloud/clients/core";
import { AdminServiceAccountSchema, type ServiceAccountStatus } from "@k2b/cloud/contracts";
import { Dialog, useToast } from "@k2b/ui/v2";
import { z } from "zod";
import { usePageSwap } from "../lib/page-swap";
import { useAccountsMessages } from "../messages";
import { useApiKeyMessages } from "./messages";
import { shortName } from "./short-name";

/**
 * The deed that disables or enables a whole service account, for the actions of its record and the menu of its key. A
 * disabled account can be enabled again; one that still waits for its app then waits again. Call it while the island
 * renders.
 */
export const useAccountSwitch = () => {
  const t = useAccountsMessages();
  const words = useApiKeyMessages();
  const toast = useToast();
  const { showChanges } = usePageSwap();
  const change = async (account: { id: string; name: string }, status: "active" | "disabled") => {
    if (
      status === "disabled" &&
      !(await Dialog.confirm({
        title: words().disableTitle({ name: account.name }),
        description: words().disableConsequence,
        confirm: words().disable,
        danger: true,
        cancel: t().cancel,
      }))
    )
      return;
    const response = await coreClient.admin.identity["service-accounts"][":id"]
      .$patch({ param: { id: account.id }, json: { status } })
      .catch(() => null);
    const body: unknown = await response?.json().catch(() => null);
    const changed = AdminServiceAccountSchema.safeParse(response?.ok ? body : null);
    if (!changed.success) {
      const refused = z.object({ message: z.string() }).safeParse(body);
      toast(refused.success ? refused.data.message : words().switchFailed, { status: "bad" });
      return;
    }
    const name = shortName(account.name);
    const said = { active: words().enabledNow, disabled: words().disabledNow, waiting: words().waitsAgain }[changed.data.status];
    toast(said({ name }), { status: "ok" });
    await showChanges();
  };
  return (account: { id: string; name: string; status: ServiceAccountStatus }) =>
    account.status === "disabled"
      ? { label: words().enableAccount, icon: "player-play", onClick: () => void change(account, "active") }
      : { label: words().disableAccount, icon: "player-pause", onClick: () => void change(account, "disabled") };
};
