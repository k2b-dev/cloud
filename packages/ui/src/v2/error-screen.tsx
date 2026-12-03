import { createUniqueId, type JSX, children as resolveChildren, Show } from "solid-js";
import { Icon } from "./marks";

export type ErrorScreenProps = {
  /** The status as it is known, such as "404": drawn large as an outline, the sign of the page. Never an icon on it. */
  code: string;
  /** What happened, in the words of the page: "Diese Seite gibt es nicht". */
  title: string;
  /** One sentence that says why or what now. */
  text: string;
  /**
   * The ways out: first the primary `Button`, then one secondary. They stand side by side, and one below the other at
   * full width on the phone.
   */
  actions: JSX.Element;
  /** A quiet invitation at the foot of the page, such as the waiting game; it never moves what stands above. */
  foot?: JSX.Element;
  /**
   * The screen in a narrow column of words, such as the Empfang frame of a visitor page: at the column's start, the code
   * smaller, the title in the lead size, the ways out over the column's whole width.
   */
  compact?: boolean;
};

/**
 * A page that stands in for one that could not open (403, 404, 5xx): the code as a large hairline numeral, the title,
 * one sentence and the ways out, in the middle of its place, with a quiet foot below. It has no head of its own; the
 * shell around it says where the person is. Stand it alone in a `Pane`.
 *
 * Its place is a stage too: a layer that plays in it (such as the waiting game, appended to the screen) sets
 * `data-k2-stage` on the screen and anchors below `[data-k2-stage-anchor]`, the words. The code then steps aside, the
 * words move to the top and stay above the layer and reachable, and the foot gives way; the layer has the room below
 * the ways out.
 */
const ErrorScreenRoot = (props: ErrorScreenProps) => {
  const title = createUniqueId();
  // made once and read from here: a `Show` that read the prop again would make it again, and a hydrating browser
  // would look for nodes the server never sent
  const foot = resolveChildren(() => props.foot);
  return (
    <section class="k2-errorscreen" data-k2-part="ErrorScreen" data-compact={props.compact ? "" : undefined} aria-labelledby={title}>
      {/* the words: where a layer that plays on the screen's stage anchors below them */}
      <div class="k2-es-stack" data-k2-stage-anchor="">
        {/* a drawing of the code, like an avatar's initials: it has no type role of the text around it */}
        <div class="k2-es-code" aria-hidden="true" data-k2-glyph="">
          {props.code}
        </div>
        <h1 class="k2-es-title k2-t-figure" id={title}>
          {props.title}
        </h1>
        <p class="k2-es-text">{props.text}</p>
        <div class="k2-es-actions">{props.actions}</div>
      </div>
      <Show when={foot()}>
        <div class="k2-es-foot">{foot()}</div>
      </Show>
    </section>
  );
};

export type ErrorScreenInviteProps = {
  /** A Tabler icon before the words, such as `robot`. */
  icon: string;
  /** The deed in one sentence, its name for assistive technology: "Mini-Spiel starten". */
  label: string;
  /** The invitation on a device with a pointer and keys: "Leertaste drücken, um dir die Zeit zu vertreiben". */
  keys: string;
  /** The key the invitation names, drawn as a key cap where it stands in `keys`, such as "Leertaste". */
  keyCap?: string;
  /** The invitation on a touch device: "Tippen, um dir die Zeit zu vertreiben". */
  touch: string;
  onClick: () => void;
};

/** The words of the invitation, the key they name as a key cap. */
const InviteKeys = (props: { text: string; name?: string }) => {
  const at = () => (props.name ? props.text.indexOf(props.name) : -1);
  return (
    <Show when={at() >= 0} fallback={props.text}>
      {props.text.slice(0, at())}
      <kbd class="k2-es-key">{props.name}</kbd>
      {props.text.slice(at() + (props.name ?? "").length)}
    </Show>
  );
};

/**
 * The quiet invitation at the foot of an error screen: a symbol and words, no frame, still a button (focusable, Enter
 * and Space press it). Both wordings stand in the server's markup; the stylesheet shows the one that fits the device,
 * so the first render is the server's.
 */
const ErrorScreenInvite = (props: ErrorScreenInviteProps) => (
  <button type="button" class="k2-es-invite" data-k2-part="ErrorScreen.Invite" aria-label={props.label} onClick={props.onClick}>
    <Icon name={props.icon} />
    <span class="k2-es-invite-keys" aria-hidden="true">
      <InviteKeys text={props.keys} name={props.keyCap} />
    </span>
    <span class="k2-es-invite-touch" aria-hidden="true">
      {props.touch}
    </span>
  </button>
);

/**
 * A page that stands in for one that could not open (403, 404, 5xx); `ErrorScreen.Invite` is the quiet invitation for
 * its foot, such as the waiting game.
 */
export const ErrorScreen = Object.assign(ErrorScreenRoot, { Invite: ErrorScreenInvite });
