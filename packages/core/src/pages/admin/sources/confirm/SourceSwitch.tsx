import { Button, Notice, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { VisitAction, VisitCode, VisitGap, VisitNote, VisitQuiet, VisitTask } from "../../../visitor.port";
import { sourceSwitchMessages } from "./messages";

/** What the page reports after a form post, or why it cannot confirm. */
export type SourceSwitchNotice = "returned" | "busy" | "invalid" | "unavailable";

export type SourceSwitchView = {
  /** The source's name for people, from its application's declaration. */
  source: string;
  /** Whether the application already manages the accounts: the page then offers giving them back. */
  switched: boolean;
  /** The first 12 hex characters of the preview's fingerprint; null without a valid one. */
  fingerprint: string | null;
  /** This page's own address: the confirmation posts to it. */
  action: string;
  /** Where giving back posts. */
  returnAction: string;
  /** Set when the browser sign-in is older than ten minutes: "Confirm identity" takes the place of the confirmation. */
  reauthenticateHref: string | null;
  /** The ticket, in the answer to the confirmation only, and when it ends. */
  issued: { ticket: string; expiresAt: string } | null;
  notice: SourceSwitchNotice | null;
};

const CONFIRM = "core-source-switch";
const GIVE_BACK = "core-source-return";

/**
 * One decision in the Empfang frame: an administrator confirms that an account source's application takes over the
 * accounts Core holds for it, for exactly the preview they compared, or gives them back to Core.
 */
export function SourceSwitch(props: { view: SourceSwitchView }) {
  const locale = useLocale();
  const t = () => sourceSwitchMessages.resolve([locale()]).t;
  const source = () => props.view.source;
  const notice = () => {
    switch (props.view.notice) {
      case "returned":
        return { tone: "neutral" as const, title: t().returnedTitle, body: t().returned };
      case "busy":
        return { tone: "warn" as const, title: t().busyTitle, body: t().busy };
      case "invalid":
        return { tone: "warn" as const, title: t().invalidTitle, body: t().invalid };
      case "unavailable":
        return { tone: "warn" as const, title: t().unavailableTitle, body: t().unavailable };
      default:
        return null;
    }
  };
  return (
    <VisitTask
      title={props.view.switched ? t().switchedTitle({ source: source() }) : t().title({ source: source() })}
      lede={props.view.switched ? t().switched : t().lede({ source: source() })}
    >
      <Show when={notice()}>
        {(shown) => (
          <VisitGap>
            <Notice tone={shown().tone} title={shown().title}>
              {shown().body}
            </Notice>
          </VisitGap>
        )}
      </Show>
      <Show
        when={props.view.issued}
        fallback={
          <>
            <Show when={!props.view.switched && props.view.fingerprint}>
              {(fingerprint) => (
                <>
                  <VisitCode label={t().fingerprint} code={fingerprint()} hint={t().fingerprintHint} />
                  <form id={CONFIRM} method="post" action={props.view.action} hidden />
                  <VisitAction>
                    <Show
                      when={props.view.reauthenticateHref}
                      fallback={
                        <Button variant="primary" icon="arrows-exchange" type="submit" form={CONFIRM}>
                          {t().confirm}
                        </Button>
                      }
                    >
                      {(href) => (
                        <Button variant="primary" icon="shield-lock" href={href()}>
                          {t().confirmIdentity}
                        </Button>
                      )}
                    </Show>
                  </VisitAction>
                </>
              )}
            </Show>
            <Show when={props.view.switched}>
              <form id={GIVE_BACK} method="post" action={props.view.returnAction} hidden />
              <VisitAction>
                <Show
                  when={props.view.reauthenticateHref}
                  fallback={
                    <Button variant="secondary" icon="arrow-back-up" type="submit" form={GIVE_BACK}>
                      {t().giveBack}
                    </Button>
                  }
                >
                  {(href) => (
                    <Button variant="primary" icon="shield-lock" href={href()}>
                      {t().confirmIdentity}
                    </Button>
                  )}
                </Show>
              </VisitAction>
            </Show>
            <Show when={props.view.reauthenticateHref}>
              <VisitNote>{t().confirmIdentityHint}</VisitNote>
            </Show>
          </>
        }
      >
        {(issued) => (
          <VisitCode label={t().ticket} code={issued().ticket} hint={t().ticketHint({ until: issued().expiresAt.slice(11, 16) })} />
        )}
      </Show>
      <VisitQuiet href="/admin" back>
        {t().back}
      </VisitQuiet>
    </VisitTask>
  );
}
