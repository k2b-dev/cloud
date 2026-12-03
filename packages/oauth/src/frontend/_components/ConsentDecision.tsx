import { useLocale } from "@k2b/ui";
import { Button } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { oauthMessages } from "../messages";
import { consentScopeLabel } from "../scope-labels";
import { scopeIcons } from "./AuthorizationParts";
import {
  AuthorizeAccount,
  AuthorizeAction,
  AuthorizeMono,
  AuthorizePair,
  AuthorizeQuietSubmit,
  AuthorizeScopes,
  AuthorizeTag,
  AuthorizeTask,
  AuthorizeTechnical,
  AuthorizeWarning,
} from "./authorize.port";

export type ConsentDecisionView = {
  request: string;
  client: { name: string; clientId: string };
  firstParty: boolean;
  reauthenticateHref: string | null;
  resource: string | null;
  redirectHost: string;
  scopes: readonly string[];
};

/** The one decision form of the page: the server's POST with the request; the pressed button sends `decision`. */
const DECISION_FORM = "oauth-decision";

/** Scopes that let the application change data stand out in the tone of a warning. */
const changing = new Set(["write", "admin"]);

/**
 * The consent of cloud-dev/core-besucherseiten-v2 (motifs 17 and 18): who asks, where it returns to, the one warning,
 * what it may do, the account it is for, "Zugriff erlauben" and the quiet "Ablehnen", the technical facts folded. A
 * self-registered application carries "Nicht geprüft" and the warning; the command line says to allow only one's own
 * sign-in. When the browser sign-in is too old for lasting access, "Identität bestätigen" takes Allow's place.
 */
export function ConsentDecision(props: { view: ConsentDecisionView; person?: { name: string; uid: string } }) {
  const locale = useLocale();
  const t = () => oauthMessages.resolve([locale()]).t;
  const app = () => props.view.client.name;
  const dynamic = () => !props.view.firstParty;
  const lede = () => {
    const text = t().returnsToHost({ host: props.view.redirectHost });
    const at = text.indexOf(props.view.redirectHost);
    return (
      <>
        {text.slice(0, at)}
        <AuthorizeMono>{props.view.redirectHost}</AuthorizeMono>
        {text.slice(at + props.view.redirectHost.length)}
      </>
    );
  };
  return (
    <AuthorizeTask
      head={<AuthorizePair unknown={dynamic()} appLabel={app()} />}
      title={
        <>
          {t().wantsAccess({ app: app() })}
          <Show when={dynamic()}>
            {" "}
            <AuthorizeTag>{t().unverified}</AuthorizeTag>
          </Show>
        </>
      }
      lede={lede()}
    >
      <form id={DECISION_FORM} method="post" action="/oauth/consent" hidden>
        <input type="hidden" name="request" value={props.view.request} />
      </form>
      <Show
        when={dynamic()}
        fallback={<AuthorizeWarning>{withIdentityHint(t().firstPartyOwnRequest, props.view.reauthenticateHref, t())}</AuthorizeWarning>}
      >
        <AuthorizeWarning title={t().selfRegisteredTitle}>
          {withIdentityHint(t().selfRegisteredBody, props.view.reauthenticateHref, t())}
        </AuthorizeWarning>
      </Show>
      <AuthorizeScopes
        title={t().mayDo({ app: app() })}
        scopes={props.view.scopes.map((scope) => ({
          icon: scopeIcons[scope] ?? "check",
          label: consentScopeLabel(scope, t()),
          strong: changing.has(scope),
        }))}
        limit={t().neverMoreThanYou({ app: app() })}
      />
      <Show when={props.person}>{(person) => <AuthorizeAccount name={person().name} meta={t().signedInAs({ uid: person().uid })} />}</Show>
      <AuthorizeAction>
        <Show
          when={props.view.reauthenticateHref}
          fallback={
            <Button variant="primary" icon="check" type="submit" form={DECISION_FORM} name="decision" value="approve">
              {t().allowAccess}
            </Button>
          }
        >
          {(href) => (
            <Button variant="primary" icon="shield-lock" href={href()}>
              {t().confirmIdentity}
            </Button>
          )}
        </Show>
      </AuthorizeAction>
      <AuthorizeQuietSubmit form={DECISION_FORM} name="decision" value="deny">
        {t().deny}
      </AuthorizeQuietSubmit>
      <AuthorizeTechnical
        title={t().technicalDetails}
        facts={[
          { label: t().clientId, value: props.view.client.clientId },
          { label: t().returnsTo, value: props.view.redirectHost },
          ...(props.view.resource ? [{ label: t().resource, value: props.view.resource }] : []),
        ]}
      />
    </AuthorizeTask>
  );
}

/** A too old sign-in adds why the person signs in again before deciding. */
const withIdentityHint = (text: string, reauthenticate: string | null, t: { confirmIdentityHint: string }) =>
  reauthenticate ? `${text} ${t.confirmIdentityHint}` : text;
