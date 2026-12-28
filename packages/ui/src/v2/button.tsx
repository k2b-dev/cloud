import type { LinkProps } from "@k2b/ssr/nav";
import type { MutationResult } from "@k2b/stdlib/solid";
import {
  createMemo,
  createSignal,
  createUniqueId,
  getOwner,
  type JSX,
  onCleanup,
  onMount,
  children as resolveChildren,
  runWithOwner,
  Show,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { BarFold } from "./bar-fold-context";
import { assistantWord } from "./button-messages";
import { linkOr } from "./link";
import type { MarkReason } from "./mark-reason";
import { Icon } from "./marks";
import { ActionMenu } from "./menu";
import { noMemo } from "./no-memo";
import { tipText } from "./tips";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";
import type { Action, OnNavigate } from "./types";

/**
 * What a Button reads of a mutation. `failure` is optional for an adapter over another mutation: without it the toast of
 * a failure offers no Retry.
 */
export type ButtonMutation = Pick<MutationResult<unknown, never>, "status" | "settledAt" | "error"> &
  Partial<Pick<MutationResult<unknown, never>, "failure">>;

type ButtonBase = {
  /**
   * The mutation this button reflects, including calls from a form or hotkey. Several buttons may share one, such as a
   * reorder: only the pressed one turns busy and reports. Cancel calls its abort() itself.
   */
  mutation?: ButtonMutation;
  /**
   * The press, usually () => save.mutate(vars). Runs alongside onClick unless disabled or busy. Pass what the deed is
   * about as `vars`: the toast's Retry repeats the failed call with them and does not run `action` again.
   */
  action?: () => unknown;
  /**
   * The final failure sentence, or one made from the error (`(error) => error.message` for the server's words); false
   * leaves reporting to an error at its place.
   */
  failed?: string | false | ((error: Error) => string);
  /**
   * The weight of the action: `primary` tinted (one per page), `secondary` softly filled (default), `ghost` without a
   * frame, `text` a quiet text button in a head or at the end of a row, `ai` with a plum tint for a deed the assistant
   * does with the person. It may stand beside a primary action. The plum already means "the assistant", so use
   * the verb alone ("Investigate" on a failed run). Assistive technology hears "Assistant" as its description unless
   * its `label` or plain words already name it (words never do: the `ai-button-words` check enforces it).
   * The height comes from the place.
   */
  variant?: "primary" | "secondary" | "ghost" | "text" | "ai";
  /** A Tabler icon name before the label. */
  icon?: string;
  /**
   * A person instead of an icon, such as the one a thread is assigned to: `avatar={<Avatar {...person} decorative />}`
   * (the label names the button). A part of its own, so a page whose buttons show no person loads no face.
   */
  avatar?: JSX.Element;
  /** A link that looks like a button. */
  href?: string;
  /** With `href`: opens the page in place on a plain click (see `OnNavigate`); a disabled link never calls it. */
  onNavigate?: OnNavigate;
  /** Before an in-place click takes over navigation, finish an open interaction. Return false to decline. */
  beforeNavigate?: LinkProps["beforeNavigate"];
  /**
   * With `href`: the browser saves what the address leads to instead of opening it; a text names the file
   * ("Kitchen quote.pdf"). Such a link never opens in place, and a disabled one downloads nothing.
   */
  download?: boolean | string;
  /** The deed of a button that has no address; never for what has one (use `href`). */
  onClick?: JSX.EventHandler<HTMLElement, MouseEvent>;
  /** The button opens a menu: a chevron after the label. */
  menu?: boolean;
  /** The button leads further, to a page with more: a chevron to the right after the label. */
  forward?: boolean;
  /**
   * A `ghost` or `text` button with words that starts a value, such as "Add file" alone in a record's value or
   * "Add" after a field's chips: its words stand on the text edge, as the value's text does, and its surface
   * reaches 8 px past them on both sides (the gap of a line of chips, so after a chip it covers nothing).
   */
  flush?: boolean;
  /** Digits of one width, where the words name a day or a number that changes while the button shows: it keeps its width. */
  evenDigits?: boolean;
  /**
   * The other words the button can show, such as "Create channel" and "Try again" on a dialog's "Start chat": the button
   * is as wide as the longest from the first paint, so new words move nothing beside it.
   */
  reserve?: readonly string[];
  /** The deed cannot be taken now: dimmed, and pressed no time; say why in the sentence beside it, or in `reason`. */
  disabled?: boolean;
  /**
   * With `disabled`: why the deed cannot be taken now. The button keeps the focus, so the keyboard, a touch and
   * assistive technology reach it: a press does nothing and shows the reason as its tip, as hover and the keyboard's
   * focus do, and assistive technology hears it as the button's description. A submit button with its reason sends
   * its form by no press, before and after the page wakes, and by no Enter in a field while it is its form's first
   * submit button. While a reason holds, the button is no submitter: do not send a form through it
   * (`requestSubmit(button)` throws).
   */
  reason?: string;
  /**
   * The deed of the button is under way, such as a save that waits for the server: a turning sign over the label, the
   * width kept, pressed no second time. Its name stays; assistive technology hears it as unavailable for now, and the
   * app says what came of the deed (a toast, a notice, the next page).
   */
  busy?: boolean;
  /**
   * A toggle and whether it is on, such as a favourite star or "reply to all": `true` shows its symbol and words in
   * the colour of pressed and says "pressed" to assistive technology; `false` is a toggle that is off. Without it the
   * button is no toggle. Not for a link (`href`) and not for the primary action.
   */
  pressed?: boolean;
  /** `submit` sends the form the button stands in; `button` by default. */
  type?: "button" | "submit";
  /**
   * With `submit`: the `id` of the form it sends, when the button does not stand inside it, such as a form of the server
   * whose fields are hidden.
   */
  form?: string;
  /** With `submit`: the name and value the form sends for this button, so two buttons send two answers (Deny, Allow). */
  name?: string;
  value?: string;
  /**
   * @deprecated Every control of a head stays on the phone now; only `floats` leaves it. `keep` changes nothing and
   * goes with the next breaking release.
   */
  keep?: boolean;
  /**
   * The page's main action in its head that `Workspace`'s `primary` repeats: on the phone the floating button stands
   * for it, so the head lets it go there (one primary per page). A head left with nothing but its path and search
   * then gives way to the host's bar; any other control keeps the head.
   */
  floats?: boolean;
  /**
   * A deed for a wide screen only, such as setting up a table, which is done on a computer: on the phone the button
   * is not there. Server and phone draw the same; the stylesheet chooses, so nothing moves when the page comes alive.
   */
  wideOnly?: boolean;
  /**
   * Deletes, removes or revokes: red ink with a subtle tint, also for a quiet button of a symbol alone. A primary
   * confirmation in a dialog stays solid red. Ask with `Dialog.confirm` before it acts.
   */
  danger?: boolean;
  /**
   * The close x of a detail's head. On the phone the detail is a page with its way back (`Pane back`) above it, which
   * stands for the x there, so the head lets it go: the detail has one way back. The head's own "…" stands right
   * before it.
   */
  closes?: boolean;
  /**
   * Opens the context column (`Pane side`) of the `Pane.Split` it stands in, while the split stacks it: the button is
   * there only then, the column gives way, and its content opens as a drawer from the end (on the phone as a sheet). The
   * button stands in the main column, in its head or its status row. The stylesheet chooses from the split's own room,
   * so server and browser draw the same. Needs the `Workspace` around the split (it opens the drawer).
   */
  opensSide?: boolean;
  /**
   * What the button's tip says on hover and on the keyboard's focus. An icon button shows its `label` by itself, so it
   * needs this only where its name says more than the eye does: ten rows with "Open invoice IN-1840" as their label and
   * "Open" as their tip. A button with words gets a tip only with this: what the words leave out, or the words
   * themselves where they give way to the symbol in a narrow place (it keeps quiet while they show). What the tip says
   * beyond the name reaches assistive technology as the button's description.
   */
  tip?: string;
  /** For a button with words: its tip. The same as `tip`, which also works for an icon button. */
  title?: string;
  /**
   * The id of what the deed is about, such as the title of its row: assistive technology hears the button's words and
   * then those ("View Kitchen quote"), so ten rows with the same deed are told apart. The words stay first.
   */
  about?: string;
};

export type ButtonProps = ButtonBase &
  (
    | {
        /** The words on the button. */
        children: JSX.Element;
        /**
         * The name assistive technology hears instead of the words, only where they alone do not say enough: it begins
         * with the words ("Open house rules" for "Open"), so a person who says them by voice still reaches it.
         * No tip (that is `tip`).
         */
        label?: string;
      }
    | {
        children?: undefined;
        /** An icon button needs a name (rule 5: wrong fails at once). */
        label: string;
      }
  );

// The tip with the reason of a disabled button (`reason`), loaded by the first button that has one: a button without a
// reason carries none of it. Where it cannot load, the browser's own hint (`title`) keeps showing the reason, and the
// next focus or press on a button with its reason asks again (as a box's reason does, controls.tsx). A signal,
// not `lazy`: the tip on its way suspends nothing, so a Suspense around the button never shows its fallback for it, and
// no Suspense of its own is needed.
const [reasonTip, setReasonTip] = createSignal<typeof MarkReason>();
let tipAsked = false;
const loadTip = () => {
  if (tipAsked) return;
  tipAsked = true;
  void import("./mark-reason").then(
    ({ MarkReason }) => setReasonTip(() => MarkReason),
    () => {
      tipAsked = false;
    },
  );
};

/**
 * The plain text among resolved children, the same on the server and in the browser. Words inside an element of their
 * own are not read: an ai button's visible words never name the assistant (the `ai-button-words` check enforces it),
 * so such a button always carries its description.
 */
const textOf = (value: unknown): string => (Array.isArray(value) ? value.map(textOf).join(" ") : typeof value === "string" ? value : "");

/**
 * Whether `text` holds `word` as a word of its own, also with a short ending ("Assistant settings", "den Assistenten
 * fragen"), but not inside a longer word ("Apply for assistantship", "Assistentenrechte").
 */
const hasWord = (text: string, word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word}\\p{L}{0,3}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The button and link behavior shared by Button, the floating action and TileButton. */
export const ButtonPart = (props: ButtonProps & { fab?: boolean; tile?: { current?: boolean } }) => {
  // the label is made once and read from here (reading `children` again would make its JSX again)
  const label = resolveChildren(() => props.children);
  // A row's closing × (a `closes` button without words) sets the row's own "…" right before itself, so the row reads
  // "…", then ×, and the Tab key goes the same way; a row without one puts its "…" at its end.
  const moreBefore = props.closes && label() === undefined ? useContext(BarFold)?.beforeClose?.() : undefined;
  // made once and read from here: reading `avatar` again would make its JSX again
  const avatar = resolveChildren(() => props.avatar);
  const iconOnly = () => label() === undefined;
  // A busy button takes no second press, as a disabled one, but keeps its look under the turning sign and keeps the
  // focus a press gave it (a native `disabled` would drop it): it says "disabled" and refuses the click, which also
  // stops a form being sent twice.
  // A bound button is busy while its mutation runs, unless another button bound to it started the call (its watcher
  // says so once loaded; until then every bound button is busy).
  const [elsewhere, setElsewhere] = createSignal(false);
  // What a press reads, read here in the button's own scope: a click and the link read them outside any owner, where an
  // app's condition (`disabled={mode() ? busy() : locked()}`) would make a memo on every read that is never disposed.
  const disabled = createMemo(() => props.disabled);
  const busyProp = createMemo(() => props.busy);
  const href = createMemo(() => props.href);
  const onNavigate = createMemo(() => props.onNavigate);
  const action = createMemo(() => props.action);
  const onClick = createMemo(() => props.onClick);
  const mutation = createMemo(() => props.mutation);
  const failed = createMemo(() => props.failed);
  // what the failure watcher reads, from its press and its reports too
  const watched = {
    get mutation() {
      return mutation();
    },
    get failed() {
      return failed();
    },
  };
  const busy = () => busyProp() || (["pending", "loading"].includes(mutation()?.status() ?? "") && !elsewhere());
  // while another bound button's call runs, this one takes no press (the mutation would drop it) and shows so
  const off = () => disabled() || busy() || elsewhere();
  // A disabled button with its reason keeps the focus (`aria-disabled`, not `disabled`), so every way reaches the reason:
  // its description, and a tip on hover, focus and press, loaded by the first such button (the browser's hint until).
  const reason = createMemo(() => (disabled() ? props.reason : undefined));
  // the assistant's deed shows its verb alone ("Untersuchen"): assistive technology hears whose deed it is, before a
  // reason, unless its name already says so (a `label` or plain words with "Assistent" in them), never said twice
  const locale = useLocale();
  const whose = () => {
    if (props.variant !== "ai") return;
    const word = assistantWord(locale());
    // the name assistive technology hears: the `label`, else the plain words (words in an element are not read)
    return hasWord(props.label ?? textOf(label()), word) ? undefined : word;
  };
  // The tip of a symbol is its name (`tip` says it shorter); a button with words has one only where it brings its own.
  const tip = () => props.tip ?? (iconOnly() ? undefined : props.title);
  const beyondName = () => {
    const words = tip();
    return words && !(props.label ?? textOf(label())).includes(words) ? words : undefined;
  };
  const description = () => [whose(), reason() ?? beyondName()].filter(Boolean).join(". ") || undefined;
  const [box, setBox] = createSignal<HTMLElement>();
  // a press before the tip is there opens it at once when it comes, for the reason it saw: a new reason, or none in
  // between (enabled and disabled again, below), takes the question back
  const [asked, setAsked] = createSignal<string>();
  // A bound button reports the failures of its mutation; the watcher loads after mount, so an island pays for it only
  // in the browser. It starts from the settle seen at mount and reports a failure that came while it loaded.
  let press: (() => void) | undefined;
  let element: HTMLElement | undefined;
  // a press before the watcher has loaded (a quick first click): the settle it came after, handed over when it loads
  let early: [since: number | null] | undefined;
  if (props.mutation) {
    const owner = getOwner();
    let active = true;
    onCleanup(() => {
      active = false;
    });
    onMount(() => {
      const seen = mutation()?.settledAt() ?? null;
      void import("./button-failure").then(({ watchButtonFailures }) => {
        if (active)
          press = runWithOwner(owner, () =>
            watchButtonFailures(
              watched,
              seen,
              () => active,
              () => (off() ? undefined : element),
              setElsewhere,
              early,
            ),
          );
      });
    });
  }
  // with `about`, the name is the button's own (its words, or its label for a symbol) and then what it is about
  // (made only then, so the ids of every other button and of the page around it stay as they were)
  const self = props.about ? createUniqueId() : "";
  // An empty href is still a link. A disabled link keeps its tag, but loses its address.
  const isLink = () => href() !== undefined;
  const liveHref = () => (off() ? undefined : href());
  const nativeButton = () => (isLink() ? undefined : props);
  const hasReason = () => reason() !== undefined;
  // A submit button with its reason is a plain button (a press before the page wakes sends nothing), and a natively
  // disabled submit button stands in its place, unseen. Enter in a field sends nothing only while that stand-in is its
  // form's first submit button in the document: after an enabled submit button of the form (such as this button outside
  // its form with `form=`, after an enabled submit button inside it), Enter goes to that one. While a reason holds, the
  // button is no submitter (`requestSubmit(button)` and `new FormData(form, button)` throw).
  const standIn = () => hasReason() && nativeButton()?.type === "submit";
  const main = (
    <Dynamic
      component={linkOr(liveHref(), isLink() ? "a" : "button")}
      href={liveHref()}
      beforeNavigate={props.beforeNavigate}
      // Only a live link uses these handlers. Link leaves downloads to the browser.
      onNavigate={onNavigate()}
      download={liveHref() === undefined || !props.download ? undefined : props.download === true ? "" : props.download}
      type={noMemo(() => (isLink() ? undefined : standIn() ? "button" : (props.type ?? "button")))}
      form={nativeButton()?.form}
      name={nativeButton()?.name}
      value={nativeButton()?.value}
      disabled={noMemo(() => (isLink() || hasReason() ? undefined : disabled()))}
      aria-disabled={(isLink() && disabled()) || busy() || elsewhere() || hasReason() ? "true" : undefined}
      aria-description={description()}
      // a disabled link with its reason is an anchor without an address, which takes no focus by itself
      role={isLink() && (hasReason() || (props.tile && off())) ? "link" : undefined}
      tabindex={isLink() && hasReason() ? 0 : undefined}
      aria-busy={busy() ? "true" : undefined}
      aria-pressed={nativeButton()?.pressed}
      aria-current={isLink() && props.tile?.current ? "page" : undefined}
      aria-label={props.label}
      id={props.about ? self : undefined}
      aria-labelledby={props.about ? `${self} ${props.about}` : undefined}
      // the browser's own hint only stands in for the reason's tip while that loads
      title={reason()}
      data-k2-tip={!hasReason() && (iconOnly() || tip()) ? tipText(tip()) : undefined}
      aria-haspopup={props.menu ? "menu" : undefined}
      // a tip that could not load is asked for again by the next focus or press (below)
      onFocusIn={() => hasReason() && loadTip()}
      onClick={(event: MouseEvent & { currentTarget: HTMLElement; target: Element }) => {
        if (off()) {
          event.preventDefault();
          if (hasReason()) {
            setAsked(reason());
            loadTip();
          }
        } else {
          if (press) press();
          else {
            const bound = mutation();
            if (bound) early = [bound.settledAt()];
          }
          action()?.();
          onClick()?.(event);
        }
      }}
      ref={(button: HTMLElement) => {
        element = button;
        setBox(button);
      }}
      class={props.tile ? "k2-tile-button" : props.fab ? "k2-btn k2-fab" : "k2-btn"}
      data-k2-part={props.tile ? "TileButton" : "Button"}
      data-busy={busy() ? "" : undefined}
      data-variant={props.variant && props.variant !== "secondary" ? props.variant : undefined}
      data-icon-only={iconOnly() ? "" : undefined}
      data-menu={props.menu ? "" : undefined}
      data-keep={props.keep ? "" : undefined}
      data-floats={props.floats ? "" : undefined}
      data-wide-only={props.wideOnly ? "" : undefined}
      data-danger={props.danger ? "" : undefined}
      data-closes={props.closes ? "" : undefined}
      data-opens-side={props.opensSide ? "" : undefined}
      data-flush={props.flush ? "" : undefined}
    >
      <>
        <Show when={avatar()} fallback={<Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>}>
          {avatar()}
        </Show>
        <Show when={!iconOnly()}>
          <span
            class={props.tile ? "k2-tile-button-body" : `k2-btn-label${props.evenDigits ? " k2-even" : ""}`}
            data-reserve={props.reserve && ""}
          >
            {/* drawn by the stylesheet, as in a menu named by a value, so a name or a test reads the shown words alone */}
            {props.reserve
              ? [<span>{label()}</span>, props.reserve.map((words) => <span aria-hidden="true" data-value={words} />)]
              : label()}
          </span>
        </Show>
        <Show when={props.menu}>
          <Icon name="chevron-down" />
        </Show>
        <Show when={props.forward}>
          <Icon name="chevron-right" />
        </Show>
        {/* the sign turns over the label, which keeps its place (and the button its width) unseen */}
        <Show when={busy()}>
          <span class="k2-btn-busy" aria-hidden="true">
            <Icon name="loader-2" />
          </span>
        </Show>
        {/* the tip stands at the end of the page (PageLayer), never inside the button or its name */}
        {/* The tip's layer and cleanup keep the element even after the reason goes away. */}
        <Show when={hasReason() && box()} keyed>
          {(at) => {
            setAsked();
            loadTip();
            return (
              <Show when={reasonTip()}>
                {(tip) => <Dynamic component={tip()} box={at} reason={reason() ?? ""} asked={asked() === reason()} alone />}
              </Show>
            );
          }}
        </Show>
      </>
    </Dynamic>
  );
  // one node, as before, for every button but a submit button with its reason
  const shown = (
    <Show when={standIn()} fallback={main}>
      {[<button type="submit" form={props.form} disabled hidden aria-hidden="true" tabindex={-1} />, main]}
    </Show>
  );
  return moreBefore === undefined ? shown : [moreBefore, shown];
};

/** The one button: round, one height per place, a link through `href`. An icon button must have a label. */
export const Button: (props: ButtonProps) => JSX.Element = ButtonPart;

/** An action as data turned into a button of the given weight; without an icon it always shows its label. */
export const ActionButton = (props: {
  action: Action;
  variant?: ButtonProps["variant"];
  iconOnly?: boolean;
  titled?: boolean;
  about?: string;
  /** As `Button floats`: the page's main action that the floating button repeats on the phone. */
  floats?: boolean;
}) => (
  <Show
    when={!props.action.items}
    // further choices: the action opens them as its menu, with its words or, in a tight place, its symbol alone
    fallback={
      <ActionMenu
        variant={props.variant}
        icon={props.action.icon}
        label={props.action.label}
        disabled={props.action.disabled}
        items={props.action.items ?? []}
        title={props.titled && !(props.iconOnly && props.action.icon) ? props.action.label : undefined}
      >
        {props.iconOnly && props.action.icon ? undefined : props.action.label}
      </ActionMenu>
    }
  >
    <Show
      when={props.iconOnly && props.action.icon}
      fallback={
        <Button
          variant={props.variant}
          icon={props.action.icon}
          forward={props.action.forward}
          title={props.titled ? props.action.label : undefined}
          about={props.about}
          href={props.action.href}
          onNavigate={props.action.onNavigate}
          onClick={() => props.action.onClick?.()}
          disabled={props.action.disabled}
          reason={props.action.reason}
          busy={props.action.busy}
          danger={props.action.danger}
          floats={props.floats}
        >
          {props.action.label}
        </Button>
      }
    >
      {(icon) => (
        <Button
          variant={props.variant}
          icon={icon()}
          label={props.action.label}
          about={props.about}
          href={props.action.href}
          onNavigate={props.action.onNavigate}
          onClick={() => props.action.onClick?.()}
          disabled={props.action.disabled}
          reason={props.action.reason}
          busy={props.action.busy}
          danger={props.action.danger}
        />
      )}
    </Show>
  </Show>
);

/** The copy button beside a value (internal to Facts); `disabled` while the value is on its way. */
export const CopyButton = (props: { label: string; value: string; disabled?: boolean }) => {
  const t = useUiMessages();
  const owner = getOwner();
  const detached: { show?: ShowToast } = {};
  // a page without https has no clipboard, and a browser may refuse it: a press never ends without a word. The toast
  // is loaded only then, so a page with `Facts` carries none of it.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
    } catch {
      const options = { status: "bad" as const };
      const page = pageToaster();
      if (page) return void page(t().notCopied, options);
      const { showDetachedToast } = await import("./toast");
      runWithOwner(owner, () => showDetachedToast(t().notCopied, options, detached));
    }
  };
  return <Button variant="ghost" icon="copy" label={`${t().copy}: ${props.label}`} disabled={props.disabled} onClick={() => void copy()} />;
};
