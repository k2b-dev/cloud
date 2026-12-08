import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { accounts, appApproval } from "@k2b/cloud/services";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { z } from "zod";
import { ssr } from "../../config";
import { approvalAvailability } from "./availability";
import { appApprovalMessages } from "./messages";
import PairScreen from "./PairScreen.island";

export default ssr<AuthContext>(async (c) => {
  const actor = c.get("user");
  const id = c.req.query("userId") ?? actor.id;
  if (!z.string().uuid().safeParse(id).success) return ssr.error(c, 404);
  if (id !== actor.id && !actor.roles.includes("admin")) return ssr.error(c, 403);
  const config = await appApproval.config(false).catch(() => null);
  if (id !== actor.id && !config?.adminPairing) return ssr.error(c, 403);
  const user = id === actor.id ? actor : await accounts.users.get({ id });
  if (!user) return ssr.error(c, 404);
  const locale = getLocale(c);
  const { t } = appApprovalMessages.resolve([locale]);
  c.header("Referrer-Policy", "no-referrer");
  const returnTo = id === actor.id ? "/me/security" : `/app/accounts/users/${id}`;
  // Returning from identity confirmation continues after the install step.
  const continuing = c.req.query("pairDevice") === id;
  c.get("page").title = id === actor.id ? t.pair : t.pairFor({ name: user.displayName || user.uid });
  return () => (
    // its own page in the Empfang frame (cloud-dev/core-besucherseiten-v2, 15 and 16): one task, a share's width
    <MinimalLayout c={c} ui="v2" reception={{ width: "share" }}>
      <PairScreen
        userId={id}
        actorId={actor.id}
        name={`${user.displayName || user.uid} (${user.uid})`}
        pairing={config?.enabled && config.appOrigin ? { appOrigin: config.appOrigin, install: !continuing } : null}
        availability={approvalAvailability(config)}
        admin={actor.roles.includes("admin")}
        returnTo={returnTo}
      />
    </MinimalLayout>
  );
});
