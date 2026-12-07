import { type AuthContext, expectUserBackedActor, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { extendedUntil, type MeErrorCode, meDeps, ownAccount } from "../../backend/me";
import { ssr } from "../../config";
import type { AccountProblem, AccountScreenProps } from "./AccountScreen";
import AccountScreen from "./AccountScreen.island";
import { accountMessages } from "./messages";

const problemOf = (code: MeErrorCode | undefined): AccountProblem =>
  code === "not_freeipa" || code === "not_owner" ? code : "unavailable";

/**
 * `/app/freeipa/me`: the signed-in person's own FreeIPA account, read from FreeIPA on the server. Today and the date
 * extending reaches come from the server too, so the page reads the same before and after the island runs.
 */
export const accountPage = ssr<AuthContext>(async (c) => {
  const user = expectUserBackedActor(c);
  const { t } = accountMessages.resolve([getLocale(c)]);
  const now = new Date();
  const read = await ownAccount(meDeps, { id: user.id, uid: user.uid, provider: user.provider, roles: user.roles }).catch(() => null);
  const initial: AccountScreenProps["initial"] = read?.ok ? { account: read.data } : { problem: problemOf(read?.error.code) };
  let extendTo: string | null = null;
  if ("account" in initial && initial.account.extend === "allowed" && initial.account.expiresAt) {
    const days = await meDeps.expiryDays().catch(() => null);
    const until = days && days > 0 ? extendedUntil(now, days) : null;
    if (until && until.getTime() > Date.parse(initial.account.expiresAt)) extendTo = until.toISOString();
  }
  return () => (
    <Layout c={c} fullWidth ui="v2" title={t.title}>
      <AccountScreen initial={initial} today={now.toISOString().slice(0, 10)} extendTo={extendTo} />
    </Layout>
  );
});
