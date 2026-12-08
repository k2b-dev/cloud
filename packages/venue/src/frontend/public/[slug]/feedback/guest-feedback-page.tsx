import { Button, useLocale } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import type { PublicStatus } from "../../../../contracts";
import { venueMessages } from "../../../../messages";
import { GuestUnavailable } from "../guest-page";
import GuestFeedback from "./GuestFeedback.port.island";
import { FeedbackClosed } from "./guest-feedback.port";

/**
 * The venue's feedback page, ported from the approved mockup (cloud-dev/core-besucherseiten-v2 v3, motifs 27 and 28,
 * MOCKUP-PORT STANDARD): one task in the form's column of the Empfang frame, under the venue's plate with the state of
 * now (`feedbackReception`). The content is the mockup's markup (`guest-feedback.port.tsx`); the form is the only
 * island. A venue that takes no feedback says so with the way back to its page, and an unknown venue shows the page
 * that reveals nothing.
 */
export const GuestFeedbackPage = (props: { status: PublicStatus | null; backUrl: string }): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <Show when={props.status} fallback={<GuestUnavailable />}>
      {(status) => {
        const name = () => status().venue.name;
        return (
          <Show
            when={status().venue.feedbackEnabled}
            fallback={
              <FeedbackClosed
                title={t().feedbackClosedTitle}
                text={t().feedbackClosedText({ name: name() })}
                back={<Button href={props.backUrl}>{name().length > 28 ? t().backToVenuePage : t().backToVenue({ name: name() })}</Button>}
              />
            }
          >
            <GuestFeedback venueId={status().venue.id} venueName={name()} backUrl={props.backUrl} />
          </Show>
        );
      }}
    </Show>
  );
};
