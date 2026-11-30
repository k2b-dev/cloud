import { type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/core-besucherseiten-v2 v3, motifs 27 (feedback) and 28 (thanks), MOCKUP-PORT
 * STANDARD: the feedback page's content as the mockup's own markup, styled by `styles/guest-feedback.port.css` under
 * `.venue-feedback`. It stands in the form's column of the Empfang frame, under the venue's plate; the controls (the
 * stars, the comment field, the buttons) come from @k2b/ui and stand in its slots.
 */

/** Why a send did not arrive, said in the form's place: its sign, its title and its sentence. */
export type FeedbackFailure = { icon: string; title: string; text: string };

/** The form: the question, what is stored, the fields, a failed send, send across the column, and the quiet way back. */
export const FeedbackForm = (props: {
  question: string;
  lead: string;
  fields: JSX.Element;
  failure?: FeedbackFailure;
  back: JSX.Element;
  send: JSX.Element;
}) => (
  <div class="venue-feedback">
    <h1>{props.question}</h1>
    <p class="vf-lede">{props.lead}</p>
    <div class="vf-fields">{props.fields}</div>
    <Show when={props.failure}>
      {(failure) => (
        <div class="vf-note" role="alert">
          <i class={`ti ti-${failure().icon}`} aria-hidden="true" />
          <div>
            <b>{failure().title}</b>
            <p>{failure().text}</p>
          </div>
        </div>
      )}
    </Show>
    <div class="vf-wide vf-send">{props.send}</div>
    <div class="vf-quiet">{props.back}</div>
  </div>
);

/** The thanks: a calm check, what arrived (the stars and the comment), and the one way on across the column. */
export const FeedbackSent = (props: { title: string; text: string; stars: JSX.Element; comment: string | null; back: JSX.Element }) => (
  <div class="venue-feedback">
    <span class="vf-mark vf-ok" aria-hidden="true">
      <i class="ti ti-circle-check" />
    </span>
    <h1>{props.title}</h1>
    <p class="vf-lede">{props.text}</p>
    <div class="vf-echo">
      {props.stars}
      <Show when={props.comment}>{(comment) => <q>{comment()}</q>}</Show>
    </div>
    <div class="vf-wide">{props.back}</div>
  </div>
);

/** Feedback is closed: says so, names the venue, and leads back to its page. */
export const FeedbackClosed = (props: { title: string; text: string; back: JSX.Element }) => (
  <div class="venue-feedback">
    <span class="vf-mark" aria-hidden="true">
      <i class="ti ti-message-off" />
    </span>
    <h1>{props.title}</h1>
    <p class="vf-lede">{props.text}</p>
    <div class="vf-wide">{props.back}</div>
  </div>
);
