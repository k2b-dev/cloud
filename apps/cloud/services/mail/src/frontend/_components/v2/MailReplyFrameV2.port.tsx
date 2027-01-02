import { Button, Menu, type MenuEntry, SegmentedControl } from "@k2b/ui/v2";
import { createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { type MailReplyFrame, type MailReplyFrameChoice, type MailReplyFrameParts, tickedChoice } from "../mail-reply-frame";
import { MailComposeSendV2 } from "./MailComposeFrameV2";
import type { MailV2Text } from "./mail-v2-messages";

// Mail V23. The reply and chat use one set of fields, one mounted editor and one toolbar.
// k2b-ui gap: the editor band has a fixed head and padding. Mail folds just the address rows
// and keeps the editor above the chat toolbar when the reading area grows.
export function MailReplyFrameV2(props: {
  parts: MailReplyFrameParts;
  text: MailV2Text;
  chat: boolean;
  width: number;
  fold: () => void;
  reveal: () => void;
}) {
  const parts = () => props.parts;
  const small = () => props.width <= 440;
  const compactTools = () => props.width <= 610;
  const [details, setDetails] = createSignal(parts().mode.value() === "forward" || parts().unfinished);
  const [writing, setWriting] = createSignal(false);
  let room: HTMLDivElement | undefined;
  onMount(() => {
    const place = room;
    if (!place) return;
    const stream = place.closest(".mail-rp")?.querySelector(".mail-stream");
    const modes = place.closest("[data-mail-reply-box-frame]")?.querySelector("[data-mail-method]");
    if (modes) {
      // The recipients stand beside the modes from the first frame on. Waiting for the observer would show them elsewhere.
      const beside = modes.getBoundingClientRect().width;
      if (beside) place.style.setProperty("--mail-modes", `${beside}px`);
      let layout = 0;
      const observer = new ResizeObserver(([change]) => {
        if (!change || !change.contentRect.width) return;
        const width = `${change.borderBoxSize[0]?.inlineSize ?? change.contentRect.width}px`;
        cancelAnimationFrame(layout);
        if (place.style.getPropertyValue("--mail-modes") !== width)
          layout = requestAnimationFrame(() => place.style.setProperty("--mail-modes", width));
      });
      observer.observe(modes);
      onCleanup(() => {
        cancelAnimationFrame(layout);
        observer.disconnect();
      });
    }
    const rest = () => {
      if (!props.chat || !writing()) return;
      if (place.contains(document.activeElement) && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setWriting(false);
    };
    // A click on a message menu or a file must land before the pinned end can move.
    const leaveEditor = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("button,a,summary,input")) return;
      rest();
    };
    stream?.addEventListener("pointerdown", leaveEditor);
    stream?.addEventListener("wheel", rest);
    onCleanup(() => {
      stream?.removeEventListener("pointerdown", leaveEditor);
      stream?.removeEventListener("wheel", rest);
    });
    // The mobile keyboard changes only the visual viewport. Keep CodeMirror's scroll margin
    // and the footer in agreement. Zoom alone must never raise the footer.
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      let scroll = place.parentElement;
      while (scroll && !/auto|scroll/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
      const bottom = Math.min(scroll?.getBoundingClientRect().bottom ?? window.innerHeight, window.innerHeight);
      const covered = Math.abs(viewport.scale - 1) < 0.01 ? Math.max(0, Math.round(bottom - viewport.offsetTop - viewport.height)) : 0;
      place.style.setProperty("--composer-keyboard", `${covered}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    onCleanup(() => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    });
  });
  const toggle = () => {
    setDetails(!details());
    if (writing()) parts().resume();
  };
  const showCopies = () => {
    parts().showBcc();
    // last, so the first of the two fields takes the focus
    parts().showCc();
    setDetails(true);
  };
  const sender = () => parts().sender();
  /** One choice under its heading: the chosen option carries the tick, a choice closes the menu. */
  const choice = (title: string, of: MailReplyFrameChoice): MenuEntry[] => [
    { title, choice: tickedChoice(of), onChoose: (value) => of.choose(value), items: of.options() },
  ];
  /** Reply, Reply all, Forward or the internal note, as one choice at the top of "More"; it waits while the mode switches. */
  const modeChoice = (): MenuEntry[] => {
    const mode = parts().mode;
    const waits = mode.disabled?.() ?? false;
    return choice(props.text.replyAs, { ...mode, options: () => mode.options().map((option) => ({ ...option, disabled: waits })) });
  };
  const senderMenu = () => (
    <Show when={sender()}>
      {(from) => (
        <Show when={from().choice} fallback={<span>{from().text}</span>}>
          {(senders) => (
            <Menu variant="text" label={senders().label()} disabled={senders().disabled?.()} items={choice(props.text.sender, senders())}>
              {details() ? from().text : props.text.from({ name: from().text })}
            </Menu>
          )}
        </Show>
      )}
    </Show>
  );
  return (
    <div
      ref={room}
      role="group"
      aria-label={parts().mode.label()}
      class="mail-write"
      data-port="mail-reply"
      data-writing={writing() ? "" : undefined}
      data-fields={details() ? "" : undefined}
      onMouseDown={(event) => {
        if (
          event.button !== 0 ||
          !(event.target instanceof HTMLElement) ||
          !event.target.closest(".mail-reply-frame-body") ||
          event.target.closest("button,a,input,textarea,[contenteditable=true],.cm-editor,summary,iframe")
        )
          return;
        event.preventDefault();
        parts().focusEnd();
      }}
      onFocusIn={(event) => {
        if (event.target instanceof HTMLElement && event.target.closest(".mail-reply-frame-body")) {
          setWriting(true);
          if (props.chat) props.reveal();
        }
      }}
      onFocusOut={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !room?.closest(".mail-rp")?.contains(event.relatedTarget) &&
          !(event.relatedTarget instanceof Element && event.relatedTarget.closest('[role="menu"],[role="listbox"]'))
        )
          setWriting(false);
      }}
    >
      <div class="mail-destination">
        <Show when={!props.chat && !details()}>
          <Menu variant="ghost" icon={parts().mode.icon()} label={parts().mode.label()} items={modeChoice()} />
        </Show>
        <span class="mail-address-toggle">
          <Show when={!details()} fallback={<Button variant="ghost" icon="chevron-up" label={props.text.foldFields} onClick={toggle} />}>
            <button type="button" class="mail-target" title={parts().recipients()} aria-label={props.text.addressFields} onClick={toggle}>
              {props.text.to} <strong>{parts().recipients() || "…"}</strong>
              {parts().copies() ? ` +${parts().copies()}` : ""}
              <i class="ti ti-chevron-down" aria-hidden="true" />
            </button>
          </Show>
        </span>
        {parts().peers}
        <Show when={!props.chat && !details()}>
          <span class="mail-from">{senderMenu()}</span>
          <Button variant="text" disabled={!parts().editable()} onClick={showCopies}>
            Cc / Bcc
          </Button>
        </Show>
        <Show when={props.chat && !small()}>
          <Button variant="ghost" icon="eye" label={parts().previewLabel()} onClick={() => parts().preview()} />
        </Show>
        <span class="mail-pop">
          <Button
            variant="ghost"
            icon="arrows-diagonal"
            label={props.text.openWindow}
            disabled={parts().writeLarge.disabled()}
            onClick={() => parts().detach()}
          />
          <Show when={!props.chat}>
            <Button variant="ghost" icon="minus" label={props.text.foldReply} onClick={props.fold} />
          </Show>
        </span>
      </div>
      <div class="mail-addresses" hidden={!details()}>
        <div class="mail-address">
          <span>{props.text.to}</span>
          {parts().to}
          <Show when={!parts().ccShown() || !parts().bccShown()}>
            <Button variant="ghost" icon="chevron-down" label={props.text.showCopies} disabled={!parts().editable()} onClick={showCopies} />
          </Show>
          <Show when={!parts().ccShown()}>
            <Button variant="text" disabled={!parts().editable()} onClick={() => parts().showCc()}>
              Cc
            </Button>
          </Show>
          <Show when={!parts().bccShown()}>
            <Button variant="text" disabled={!parts().editable()} onClick={() => parts().showBcc()}>
              Bcc
            </Button>
          </Show>
        </div>
        {parts().fields((name, run) => (
          <Button variant="ghost" icon="x" label={props.text.hideField({ name })} onClick={run} />
        ))}
        <div class="mail-address mail-sender-row">
          <span>{props.text.fromField}</span>
          {senderMenu()}
          <small>{sender()?.address}</small>
          <Show when={parts().tools.signature()}>
            {(sig) => (
              <Menu
                variant="text"
                icon={small() ? "signature" : undefined}
                keepFocus
                name={props.text.signature}
                label={sig().label()}
                disabled={sig().disabled?.()}
                items={choice(props.text.signature, sig())}
              >
                {small() ? null : props.text.signature}{" "}
                {
                  sig()
                    .options()
                    .find((option) => option.value === sig().value())?.label
                }
              </Menu>
            )}
          </Show>
        </div>
      </div>
      {parts().top}
      {parts().body}
      {parts().hint}
      <footer class="mail-foot">
        <div class="mail-tools">
          {parts().tools.formatting()}
          <span class="mail-divider" />
          <Button
            variant="ghost"
            icon="paperclip"
            label={parts().tools.attach.label()}
            disabled={parts().tools.attach.disabled()}
            onClick={() => parts().tools.attach.run()}
          />
          <Show when={!compactTools() && (!props.chat || !details()) && parts().tools.signature()}>
            {(signature) => (
              <Menu
                variant="ghost"
                icon="signature"
                keepFocus
                label={signature().label()}
                disabled={signature().disabled?.()}
                items={choice(props.text.signature, signature())}
              />
            )}
          </Show>
          <Show when={!compactTools()}>
            <Button
              variant="ghost"
              icon="sparkles"
              label={parts().tools.assistant.label()}
              disabled={parts().tools.assistant.disabled()}
              onClick={() => parts().tools.assistant.run()}
            />
          </Show>
          <Menu
            variant="ghost"
            icon="dots"
            label={parts().tools.more.label()}
            items={[
              ...modeChoice(),
              ...parts().tools.more.items(),
              ...(props.chat
                ? [
                    {
                      label: parts().sendLater.label(),
                      icon: "clock",
                      items: parts()
                        .sendLater.items()
                        .filter((item) => item !== "separator" && !("title" in item)),
                    },
                  ]
                : []),
              ...(compactTools()
                ? [
                    {
                      label: parts().tools.assistant.label(),
                      icon: "sparkles",
                      disabled: parts().tools.assistant.disabled(),
                      onClick: () => parts().tools.assistant.run(),
                    },
                  ]
                : []),
              {
                label: parts().writeLarge.label(),
                icon: "arrows-diagonal",
                disabled: parts().writeLarge.disabled(),
                onClick: () => parts().writeLarge.run(),
              },
              ...(compactTools()
                ? [
                    {
                      label: parts().discard.label(),
                      icon: "trash",
                      danger: true,
                      disabled: parts().discard.disabled(),
                      onClick: () => parts().discard.run(),
                    },
                  ]
                : []),
            ]}
          />
        </div>
        <div class="mail-post">
          {parts().status}
          <Show when={!compactTools()}>
            <Button
              danger
              variant="ghost"
              icon="trash"
              label={parts().discard.label()}
              disabled={parts().discard.disabled()}
              onClick={() => parts().discard.run()}
            />
          </Show>
          <Show
            when={props.chat || small()}
            fallback={<MailComposeSendV2 send={parts().send} later={parts().sendLater} text={props.text} />}
          >
            <Button
              variant="primary"
              icon="send"
              label={parts().send.label()}
              busy={parts().send.busy()}
              disabled={parts().send.disabled()}
              reason={parts().send.blocked() ?? undefined}
              onClick={() => parts().send.run()}
            />
            <Show when={!props.chat}>
              <Menu variant="primary" icon="chevron-down" label={props.text.sendOptions} items={parts().sendLater.items()} />
            </Show>
          </Show>
        </div>
      </footer>
    </div>
  );
}

/** The reply on a phone before its editor stands: to whom it goes, and the plain field of the first words. */
export function MailReplyFirstWords(props: { text: MailV2Text; to: string; copies: number; children: JSX.Element }) {
  return (
    <div class="mail-write mail-first-words" data-port="mail-reply">
      <div class="mail-destination">
        <span class="mail-target">
          {props.text.to} <strong>{props.to || "…"}</strong>
          {props.copies ? ` +${props.copies}` : ""}
        </span>
      </div>
      {props.children}
    </div>
  );
}

export function MailReplyModes(props: {
  state: Parameters<NonNullable<MailReplyFrame["modes"]>>[0];
  hasSummary: boolean;
  noteLabel: string;
  text: MailV2Text;
  chat: boolean;
  width: number;
  summary: boolean;
  setSummary: (value: boolean) => void;
}) {
  const icons = () => props.width <= (props.chat ? 740 : 620);
  const phone = () => props.width <= 510;
  return (
    <div class="mail-method" data-mail-method data-port="mail-reply">
      <Show
        when={props.chat && !props.state.note()}
        fallback={
          <SegmentedControl
            compact
            label={props.text.replyAs}
            value={!props.state.note() ? "mail" : props.summary ? "summary" : "note"}
            onChange={(value) => {
              props.setSummary(value === "summary");
              if (value === "mail") props.state.write();
              else props.state.annotate();
            }}
            options={[
              { label: props.state.mailLabel(), icon: phone() ? undefined : props.state.mailIcon(), value: "mail" },
              { label: props.noteLabel, icon: "note", iconOnly: icons(), value: "note" },
              ...(props.hasSummary ? [{ label: props.text.shortly, icon: "file-description", iconOnly: icons(), value: "summary" }] : []),
            ]}
          />
        }
      >
        {/* In chat the first segment opens the reply method menu. Keep the menu trigger and
          the two other actions distinct, never a button inside a radio. */}
        <div class="mail-chat-method" role="group" aria-label={props.text.replyAs}>
          <Menu
            variant="ghost"
            icon={phone() ? undefined : props.state.mailIcon()}
            disabled={props.state.method.disabled?.()}
            name={props.text.replyAs}
            items={[
              {
                title: props.text.replyAs,
                choice: tickedChoice(props.state.method),
                items: props.state.method.options().filter((item) => item.value !== "note"),
                onChoose: props.state.method.choose,
              },
            ]}
          >
            {props.state.mailLabel()}
          </Menu>
          <Button
            variant="ghost"
            icon="note"
            label={props.noteLabel}
            onClick={() => {
              props.setSummary(false);
              props.state.annotate();
            }}
          >
            {icons() ? undefined : props.noteLabel}
          </Button>
          <Show when={props.hasSummary}>
            <Button
              variant="ghost"
              icon="file-description"
              label={props.text.shortly}
              onClick={() => {
                props.setSummary(true);
                props.state.annotate();
              }}
            >
              {icons() ? undefined : props.text.shortly}
            </Button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
