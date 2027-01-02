import { type AuthContext, auth, getLocale, type RequestCaller } from "@k2b/cloud/server";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { Button } from "@k2b/ui/v2";
import { ssr } from "../config";
import { oauth } from "../service/oauth";
import { AuthorizeAction, AuthorizeFacts, AuthorizeTask } from "./_components/authorize.port";
import { type ErrorReason, isErrorReason, mayBeNamed } from "./error-reasons";
import { oauthMessages } from "./messages";

type Messages = ReturnType<typeof oauthMessages.resolve>["t"];

/** The sentence of each reason; `app` is the application's registered name where the reason names one. */
const sentences: Record<ErrorReason, (t: Messages, app?: string) => string> = {
  consent_missing: (t) => t.consentMissing,
  consent_invalid: (t) => t.consentInvalid,
  consent_expired: (t) => t.consentNoLongerValid,
  client_unavailable: (t) => t.clientUnavailable,
  origin_invalid: (t) => t.consentOriginInvalid,
  account_not_allowed: (t, app) => (app ? t.accountNotAllowedFor({ app }) : t.deviceNoAccess),
  web_session_required: (t) => t.webSessionRequired,
  device_session_required: (t) => t.deviceSessionRequired,
  sign_in_again: (t) => t.deviceSignInAgain,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The name of the application a device request was refused for, bound to that refusal: the request is open, its
 * application is one an administrator set up (`mayBeNamed`), and the signed-in person is indeed not allowed to use it.
 * Anything else names nothing, so a guessed request or client reveals no name.
 */
const refusedApp = async ({ account, person }: RequestCaller, request: string | undefined): Promise<string | undefined> => {
  if (account.kind !== "person" || !person || !request || !UUID.test(request)) return undefined;
  const pending = await oauth.device.getPending(request);
  const client = pending ? await oauth.clients.getByClientId({ clientId: pending.clientId }) : null;
  if (!client || !mayBeNamed(client)) return undefined;
  const allowed = await oauth.clients.canAuthorizeUser({ client, user: person });
  return allowed ? undefined : client.name;
};

/** The page a person sees when this app refuses or cannot continue an authorization: the one reason, once. */
export default ssr<AuthContext>(async (c) => {
  const { t } = oauthMessages.resolve([getLocale(c)]);
  const sent = c.req.query("error") ?? "";
  const reason = isErrorReason(sent) ? sent : undefined;
  // the page is open to anyone, so nobody may be signed in
  const app = reason === "account_not_allowed" && c.get("actor") ? await refusedApp(auth.getCaller(c), c.req.query("request")) : undefined;
  const sentence = reason ? sentences[reason](t, app) : t.unknownError;

  c.get("page").title = t.authorizationError;
  return () => (
    // a page of the Empfang frame (cloud-dev/core-besucherseiten-v2, 19): the one reason, its code, the way on
    <MinimalLayout c={c} ui="v2" reception={{ width: "form" }}>
      <AuthorizeTask title={t.authorizationFailed} lede={sentence}>
        <AuthorizeFacts facts={[{ label: t.errorCode, value: reason ?? "unknown_error", mono: true }]} />
        <AuthorizeAction>
          <Button variant="primary" icon="home" href="/">
            {t.backHome}
          </Button>
        </AuthorizeAction>
      </AuthorizeTask>
    </MinimalLayout>
  );
});
