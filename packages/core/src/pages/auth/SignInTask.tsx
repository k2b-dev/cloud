import { useLocale } from "@k2b/ui";
import { Button, Notice, SegmentedControl } from "@k2b/ui/v2";
import { createSignal, type JSX, Show } from "solid-js";
import { VisitAlternatives, VisitGap, VisitHelp, type VisitLink, VisitNote, VisitTask } from "../visitor.port";
import { authMessages } from "./messages";
import { PasskeyButton } from "./PasskeyButton";

/**
 * What the sign-in page hands its form: the heading and its sentence, the kinds of account, the other ways in and the
 * help links. Plain data, so the form's island renders the whole task and can change its heading as the task moves on
 * (a link was sent, the browser asks for a passkey).
 */
export type SignInFrame = {
  title: string;
  lede?: string;
  /** A done state in place of the sentence, such as "Du bist abgemeldet." */
  ok?: string;
  /** The kinds of account, each its own address; only with more than one. */
  kinds?: { label: string; value: string; options: { value: string; label: string; href: string }[] };
  /** The passkey as another way in. */
  passkey?: { redirectTo?: string; forget?: boolean };
  /** The app as another way in. */
  app?: VisitLink;
  /** A quiet sentence under the ways, such as what a shared workstation remembers. */
  note?: string;
  help: VisitLink[];
};

/**
 * The sign-in task of cloud-dev/core-besucherseiten-v2: the heading, the kind of account, the form, "oder" and the
 * other ways in, the help links. A form that moved on (`lede`, `title`, `alone`) replaces the heading's words and
 * stands without the kinds and the other ways; the help links stay.
 */
export function SignInTask(props: {
  frame: SignInFrame;
  /** The heading of a form that moved on, such as "Schau in dein Postfach". */
  title?: string;
  /** The sentence of a form that moved on. */
  lede?: JSX.Element;
  /** The form stands alone: no kind of account and no other ways, such as after a link was sent. */
  alone?: boolean;
  children: JSX.Element;
}) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [waiting, setWaiting] = createSignal(false);
  const [failure, setFailure] = createSignal<string>();
  const ways = () => !props.alone && (props.frame.passkey !== undefined || props.frame.app !== undefined);
  return (
    <VisitTask
      title={props.title ?? props.frame.title}
      lede={waiting() ? t().passkeyLede : (props.lede ?? props.frame.lede)}
      ok={waiting() || props.lede !== undefined ? undefined : props.frame.ok}
    >
      <Show when={!props.alone ? props.frame.kinds : undefined}>
        {(kinds) => (
          <VisitGap>
            <SegmentedControl label={kinds().label} value={kinds().value} options={kinds().options} wide />
          </VisitGap>
        )}
      </Show>
      {props.children}
      <Show when={ways()}>
        <VisitAlternatives or={t().or}>
          <Show when={props.frame.passkey}>
            {(passkey) => (
              <PasskeyButton redirectTo={passkey().redirectTo} forget={passkey().forget} onWaiting={setWaiting} onFailure={setFailure} />
            )}
          </Show>
          <Show when={props.frame.app}>
            {(app) => (
              <Button icon="device-mobile" href={app().href}>
                {app().label}
              </Button>
            )}
          </Show>
        </VisitAlternatives>
        <Show when={failure()}>
          {(message) => (
            <VisitGap small>
              <Notice tone="bad" inset>
                {message()}
              </Notice>
            </VisitGap>
          )}
        </Show>
      </Show>
      <Show when={props.frame.note}>{(note) => <VisitNote>{note()}</VisitNote>}</Show>
      <VisitHelp links={props.frame.help} />
    </VisitTask>
  );
}
