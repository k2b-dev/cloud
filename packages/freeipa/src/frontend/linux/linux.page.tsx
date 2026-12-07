import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { AdminLayout } from "@k2b/cloud/ssr";
import { listLinuxIdentities } from "../../backend/accounts/linux";
import { ssr } from "../../config";
import { accountMessages } from "../account/messages";
import { freeipaNavigation } from "../navigation";
import type { LinuxPage } from "./LinuxScreen";
import LinuxScreen from "./LinuxScreen.island";

/** The Linux IDs of every FreeIPA user; a failed read is the list's own Failed state. */
export const linuxPage = ssr<AuthContext>(async (c) => {
  const { t } = accountMessages.resolve([getLocale(c)]);
  const initial: LinuxPage = await listLinuxIdentities().catch(() => null);
  return () => (
    <AdminLayout c={c} ui="v2" title={t.linuxIdentities}>
      <LinuxScreen nav={freeipaNavigation(c, "linux")} initial={initial} />
    </AdminLayout>
  );
});
