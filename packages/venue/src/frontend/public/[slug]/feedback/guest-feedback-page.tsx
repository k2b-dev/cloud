import { Button, Canvas, Cover, Pane, pageAccent, useLocale, Workspace } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import type { PublicStatus } from "../../../../contracts";
import { venueMessages } from "../../../../messages";
import { GuestUnavailable, Head } from "../guest-page";
import GuestFeedback from "./GuestFeedback.island";
import { FeedbackClosed } from "./guest-feedback.port";

/**
 * The venue's feedback page, ported from the approved mockup (cloud-dev/w5-rest v1, MOCKUP-PORT STANDARD): one task
 * under the same head and a slim banner. The content is the mockup's markup in a Canvas (`guest-feedback.port.tsx`);
 * the form is the only island. A venue that takes no feedback says so with the way back to its page, and an unknown
 * venue shows the page that reveals nothing.
 */
export const GuestFeedbackPage = (props: { status: PublicStatus | null; backUrl: string }): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <Show when={props.status} fallback={<GuestUnavailable />}>
      {(status) => {
        const name = () => status().venue.name;
        return (
          <Workspace static accent={pageAccent(status().venue.accentColor)} head={<Head status={status()} t={t()} />}>
            <Pane label={t().feedback}>
              {/* the slim banner says where the guest is; without one nothing stands here */}
              <Cover src={status().venue.bannerBase64 ?? undefined} alt="" slim />
              <Canvas label={t().feedback}>
                <Show
                  when={status().venue.feedbackEnabled}
                  fallback={
                    <FeedbackClosed
                      title={t().feedbackClosedTitle}
                      text={t().feedbackClosedText({ name: name() })}
                      back={
                        <Button href={props.backUrl}>{name().length > 28 ? t().backToVenuePage : t().backToVenue({ name: name() })}</Button>
                      }
                    />
                  }
                >
                  <GuestFeedback venueId={status().venue.id} venueName={name()} backUrl={props.backUrl} />
                </Show>
              </Canvas>
            </Pane>
          </Workspace>
        );
      }}
    </Show>
  );
};
