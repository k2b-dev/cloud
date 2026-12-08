import { mutation } from "@k2b/stdlib/solid";
import { announce, Button, Field, Input, Rating, useLocale } from "@k2b/ui/v2";
import { createSignal, Match, Switch } from "solid-js";
import { apiClient } from "../../../../api/client";
import { venueMessages } from "../../../../messages";
import { FeedbackClosed, FeedbackForm, FeedbackSent } from "./guest-feedback.port";

/** The longest comment the server takes (`FeedbackInputSchema`). */
export const FEEDBACK_COMMENT_MAX = 2_000;

/** Why a send did not arrive: the connection, or too many ratings from one network in a short time. */
type Failure = "connection" | "limited";

type Sent = { rating: number; comment: string | null };

export type GuestFeedbackProps = {
  venueId: string;
  venueName: string;
  /** The venue's guest page, the one way on after sending or when feedback is closed. */
  backUrl: string;
};

/**
 * The feedback form of a venue's guest page: stars (required), a comment (optional), and send. A send that fails
 * keeps both and offers "Send again"; feedback that closed between loading and sending shows the closed page in place.
 * A duplicate send after an uncertain timeout costs one extra anonymous rating; the busy button blocks a second press.
 */
export default function GuestFeedback(props: GuestFeedbackProps) {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const [rating, setRating] = createSignal<number | null>(null);
  const [comment, setComment] = createSignal("");
  const [failure, setFailure] = createSignal<Failure | null>(null);
  const [sent, setSent] = createSignal<Sent | null>(null);
  const [closed, setClosed] = createSignal(false);
  // a long name would crowd the bar: the way back then says where it leads in general words
  const back = () => (props.venueName.length > 28 ? t().backToVenuePage : t().backToVenue({ name: props.venueName }));
  const reading = (count: number) => t().ratingReading({ count, word: t().ratingWord({ count }) });

  const submission = mutation.create({
    mutation: async (input: Sent, { abortSignal }) => {
      const response = await apiClient.public[":id"].feedback.$post(
        { param: { id: props.venueId }, json: input },
        { init: { signal: abortSignal } },
      );
      // the form sends only what the server takes, so a refusal means feedback closed or the page went away
      if (response.status === 404 || response.status === 400) {
        setClosed(true);
        return;
      }
      if (!response.ok) throw new Error(response.status === 429 ? "limited" : "connection");
      setFailure(null);
      setSent(input);
      announce(t().feedbackThanks);
    },
    onError: (error) => setFailure(error.message === "limited" ? "limited" : "connection"),
  });
  const sending = () => submission.loading();
  const send = () => {
    const stars = rating();
    if (stars === null || sending()) return;
    return submission.mutate({ rating: stars, comment: comment().trim() || null });
  };

  return (
    // the mockup's markup (guest-feedback.port.tsx) with @k2b/ui's controls in its slots
    <Switch
      fallback={
        <FeedbackForm
          question={t().visitQuestion}
          lead={t().feedbackStored}
          fields={
            <>
              {/* five stars as one radio group; the field gives their name, `required` and the words of the choice */}
              <Field label={t().rating} name="rating" required hint={rating() === null ? t().chooseStars : reading(rating()!)}>
                <Rating value={rating() ?? undefined} onChange={setRating} disabled={sending()} />
              </Field>
              <Field label={t().comment} name="comment" optional={t().commentOptional} hint={t().commentLimit}>
                <Input
                  multiline
                  rows={3}
                  maxLength={FEEDBACK_COMMENT_MAX}
                  placeholder={t().commentPlaceholder}
                  value={comment()}
                  onInput={setComment}
                  disabled={sending()}
                />
              </Field>
            </>
          }
          failure={
            failure() === null
              ? undefined
              : failure() === "limited"
                ? { icon: "clock", title: t().notSent, text: t().notSentRateLimit }
                : { icon: "wifi-off", title: t().notSent, text: t().notSentConnection }
          }
          // feedback needs a script: the island sends the form (decided; v2 has no form that sends without one)
          back={
            <Button variant="text" href={props.backUrl}>
              {back()}
            </Button>
          }
          send={
            <Button variant="primary" mutation={submission} failed={false} disabled={rating() === null} action={send}>
              {failure() ? t().sendAgain : t().sendFeedback}
            </Button>
          }
        />
      }
    >
      <Match when={closed()}>
        <FeedbackClosed
          title={t().feedbackClosedTitle}
          text={t().feedbackClosedText({ name: props.venueName })}
          back={<Button href={props.backUrl}>{back()}</Button>}
        />
      </Match>
      <Match when={sent()}>
        {(arrived) => (
          <FeedbackSent
            title={t().feedbackThanks}
            text={t().feedbackArrived}
            stars={<Rating readOnly value={arrived().rating} />}
            comment={arrived().comment}
            back={<Button href={props.backUrl}>{back()}</Button>}
          />
        )}
      </Match>
    </Switch>
  );
}
