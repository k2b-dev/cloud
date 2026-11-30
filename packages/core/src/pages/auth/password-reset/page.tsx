import { getLocale } from "@k2b/cloud/server";
import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { isSignOutOthersRetry } from "../../sign-out-others";
import { VisitTask } from "../../visitor.port";
import { authMessages } from "../messages";
import PasswordResetCompleteForm from "./PasswordResetCompleteForm.island";
import PasswordResetRequestForm from "./PasswordResetRequestForm.island";

/** Email password reset page for IPA-backed accounts. */
export default ssr(async (c) => {
  const locale = getLocale(c);
  const t = authMessages.resolve([locale]).t;
  const params = new URL(c.req.url).searchParams;
  const token = params.get("token") ?? undefined;
  // After the password was set, the address keeps only the sign-out retry, without the used token.
  const retry = isSignOutOthersRetry(params);
  const completing = !!token || retry;
  const redirectTo = normalizeRedirectTo(params.get("redirectTo"));

  const formTitle = completing ? t.setNewPassword : t.resetYourPassword;
  const formSubtitle = completing ? t.resetLinkDescription : t.resetRequestDescription;

  c.get("page").title = formTitle;
  return () => (
    <MinimalLayout c={c} ui="v2" reception={{ width: "form" }}>
      {completing ? (
        <VisitTask title={formTitle} lede={formSubtitle}>
          <PasswordResetCompleteForm token={token ?? ""} redirectTo={redirectTo} signOutFailed={retry} />
        </VisitTask>
      ) : (
        // the request's heading changes once the link is sent, so its island holds it
        <PasswordResetRequestForm title={formTitle} lede={formSubtitle} redirectTo={redirectTo} />
      )}
    </MinimalLayout>
  );
});
