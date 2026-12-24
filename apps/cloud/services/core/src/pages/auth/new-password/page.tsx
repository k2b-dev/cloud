import { getLocale } from "@k2b/cloud/server";
import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { isSignOutOthersRetry } from "../../sign-out-others";
import { VisitTask } from "../../visitor.port";
import { authMessages } from "../messages";
import NewPasswordForm from "./NewPasswordForm.island";

/** The longest name the link may suggest: FreeIPA user names stay far below it. */
const USERNAME_MAX = 255;

/** Set new password page (for expired/temporary passwords). */
export default ssr(async (c) => {
  const locale = getLocale(c);
  const t = authMessages.resolve([locale]).t;
  const params = new URL(c.req.url).searchParams;
  // only a suggestion for the editable name field, bounded like a FreeIPA user name
  const user = (params.get("ipa-uid") ?? "").slice(0, USERNAME_MAX);
  const redirectTo = normalizeRedirectTo(params.get("redirectTo"));

  c.get("page").title = t.setNewPassword;
  return () => (
    <MinimalLayout c={c} ui="v2" reception={{ width: "form" }}>
      <VisitTask title={t.setNewPassword} lede={t.expiredPasswordDescription}>
        <NewPasswordForm defaultUsername={user} redirectTo={redirectTo} signOutFailed={isSignOutOthersRetry(params)} />
      </VisitTask>
    </MinimalLayout>
  );
});
