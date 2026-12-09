import { Button, Notice, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { VisitAction, VisitEmphasis, VisitGap, VisitNote, VisitQuiet, VisitTask } from "../../../visitor.port";
import { takeoverMessages } from "./messages";

/** Why Core did not issue the ticket; every reason but `unavailable` holds until something else changes. */
export type TakeoverRefusal = "administrator" | "not_core" | "linux_identity" | "not_owner" | "unavailable";

export type TakeoverView = {
  name: string;
  uid: string;
  /** The source's name for people, from its application's declaration. */
  source: string;
  /** This page's own address: the form posts the confirmation to it. */
  action: string;
  /** The page of the source application that sent the administrator here; Cancel leads back to it. */
  back: string;
  /** Set when the browser sign-in is older than ten minutes: "Confirm identity" takes the place of the move. */
  reauthenticateHref: string | null;
  refusal: TakeoverRefusal | null;
};

const FORM = "core-takeover";

/**
 * One decision in the Empfang frame (cloud-dev/core-besucherseiten-v2): which account moves to which source, what
 * changes for it, the move itself and the quiet way back to the source application.
 */
export function Takeover(props: { view: TakeoverView }) {
  const locale = useLocale();
  const t = () => takeoverMessages.resolve([locale()]).t;
  const source = () => props.view.source;
  const name = () => props.view.name;
  const refusal = () => {
    switch (props.view.refusal) {
      case "administrator":
        return { title: t().administratorTitle, body: t().administrator({ name: name() }) };
      case "not_core":
        return { title: t().notCoreTitle, body: t().notCore({ source: source() }) };
      case "linux_identity":
        return { title: t().linuxIdentityTitle, body: t().linuxIdentity({ name: name(), source: source() }) };
      case "not_owner":
        return { title: t().notOwnerTitle({ source: source() }), body: t().notOwner({ source: source() }) };
      case "unavailable":
        return { title: t().unavailableTitle, body: t().unavailable };
      default:
        return null;
    }
  };
  // Only a passing failure leaves the move in place; the others need a change elsewhere first.
  const movable = () => props.view.refusal === null || props.view.refusal === "unavailable";
  return (
    <VisitTask
      title={t().title({ name: name(), source: source() })}
      // what the move does, only while it can happen
      lede={movable() ? <VisitEmphasis text={t().lede({ uid: props.view.uid, source: source() })} part={props.view.uid} /> : undefined}
    >
      <Show when={refusal()}>
        {(notice) => (
          <VisitGap>
            <Notice tone="warn" title={notice().title}>
              {notice().body}
            </Notice>
          </VisitGap>
        )}
      </Show>
      <Show when={movable()}>
        <form id={FORM} method="post" action={props.view.action} hidden />
        <VisitAction>
          <Show
            when={props.view.reauthenticateHref}
            fallback={
              <Button variant="primary" icon="arrows-exchange" type="submit" form={FORM}>
                {t().move({ source: source() })}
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
        <Show when={props.view.reauthenticateHref}>
          <VisitNote>{t().confirmIdentityHint}</VisitNote>
        </Show>
      </Show>
      <VisitQuiet href={props.view.back} back>
        {t().cancel}
      </VisitQuiet>
    </VisitTask>
  );
}
