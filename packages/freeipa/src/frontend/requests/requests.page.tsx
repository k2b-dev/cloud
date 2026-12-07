import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { AdminLayout } from "@k2b/cloud/ssr";
import { listRequests } from "../../backend/requests";
import { ssr } from "../../config";
import { freeipaNavigation } from "../navigation";
import { requestMessages } from "./messages";
import type { RequestsPage } from "./RequestsScreen";
import RequestsScreen from "./RequestsScreen.island";

/** The account requests that wait for an administrator; a failed read is the list's own Failed state. */
export const requestsPage = ssr<AuthContext>(async (c) => {
  const { t } = requestMessages.resolve([getLocale(c)]);
  const initial: RequestsPage = await listRequests().catch(() => null);
  return () => (
    <AdminLayout c={c} ui="v2" title={t.requests}>
      <RequestsScreen nav={freeipaNavigation(c, "requests")} initial={initial} />
    </AdminLayout>
  );
});
