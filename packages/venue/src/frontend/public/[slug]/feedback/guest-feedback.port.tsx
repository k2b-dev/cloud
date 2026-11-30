import { type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/w5-rest v1, page 2 (MOCKUP-PORT STANDARD, 29.11.): the feedback page's content
 * as the mockup's own markup, styled by `styles/guest-feedback.port.css` under `.venue-feedback`. The page places it
 * in a `Canvas`; the controls (the stars, the comment field, the buttons) come from @k2b/ui and stand in its slots.
 */

/** Why a send did not arrive, said in the form's place: its sign, its title and its sentence. */
export type FeedbackFailure = { icon: string; title: string; text: string };

/** The form: the question, what is stored, the fields, a failed send, and the way back beside the send button. */
export const FeedbackForm = (props: {
  question: string;
  lead: string;
  fields: JSX.Element;
  failure?: FeedbackFailure;
  back: JSX.Element;
  send: JSX.Element;
}) => (
  <div class="venue-feedback">
    <div class="vf-fb">
      <h2>{props.question}</h2>
      <p class="vf-lead">{props.lead}</p>
      <div class="vf-fields">{props.fields}</div>
      <Show when={props.failure}>
        {(failure) => (
          <div class="vf-ntc" role="alert">
            <i class={`ti ti-${failure().icon} vf-sign`} aria-hidden="true" />
            <div>
              <b>{failure().title}</b>
              <p>{failure().text}</p>
            </div>
          </div>
        )}
      </Show>
    </div>
    <div class="vf-bar">
      {props.back}
      <span class="vf-sp" />
      {props.send}
    </div>
  </div>
);

/** The thanks: what arrived (the stars and the comment), and the one way on. */
export const FeedbackSent = (props: { title: string; text: string; stars: JSX.Element; comment: string | null; back: JSX.Element }) => (
  <div class="venue-feedback">
    <div class="vf-sent">
      <span class="vf-ok" aria-hidden="true">
        <i class="ti ti-check" />
      </span>
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      <div class="vf-echo">
        {props.stars}
        <Show when={props.comment}>{(comment) => <q>{comment()}</q>}</Show>
      </div>
    </div>
    <div class="vf-sent-bar">{props.back}</div>
  </div>
);

/** Feedback is closed: says so, names the venue, and leads back to its page. */
export const FeedbackClosed = (props: { title: string; text: string; back: JSX.Element }) => (
  <div class="venue-feedback">
    <div class="vf-empty">
      <span class="vf-big" aria-hidden="true">
        <i class="ti ti-message-off" />
      </span>
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      {props.back}
    </div>
  </div>
);
