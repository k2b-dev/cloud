import { Composer, type ComposerField } from "@k2b/editor/composer";
import { Button, Menu, type MenuEntry, phoneQuery, Text } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { MailComposeFrameParts, MailComposeFrameSend } from "../mail-compose-frame";
import type { MailReplyFrameChoice } from "../mail-reply-frame";
import type { MailV2Text } from "./mail-v2-messages";

/**
 * A new message, or a draft in its own place, in the v2: the mockup's window ("Neue Nachricht") around Mail's own
 * draft. Three rows say from whom, to whom and about what (Cc and Bcc join as rows of their own); the text scrolls
 * between them and the bar, which holds Formatting, Attach, Signature, Calendar and "More", Discard, the status,
 * "Send later" and Send. Every deed is the composer's own (`MailComposer`): the frame places it and decides nothing.
 *
 * k2b-ui gaps, until v2 has them: no recipient field and no text field without its box (Mail's chips and its subject
 * stand in the rows), no window (the floating window is v1), no split button (Send later is its own menu beside Send).
 */
export function MailComposeFrameV2(props: { parts: MailComposeFrameParts; text: MailV2Text }) {
  const parts = () => props.parts;
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    const media = window.matchMedia(phoneQuery);
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener("change", update);
    onCleanup(() => media.removeEventListener("change", update));
  });
  /** One choice under its heading: the chosen option carries the tick, a choice closes the menu. */
  const choice = (title: string, of: MailReplyFrameChoice): MenuEntry[] => [
    { title, choice: of.value(), onChoose: (value) => of.choose(value), items: of.options() },
  ];
  // Each row is made once, so showing Cc and Bcc adds two rows and leaves the others (and a focused field) in place.
  // As the mockup: the sender's name and address on the row, its menu as the chevron at the row's end.
  const from: ComposerField = {
    label: props.text.fromField,
    value: (
      <Show when={parts().sender()}>
        {(sender) => (
          <>
            <Text weight="strong">{sender().name}</Text>
            <Show when={sender().address}>
              <Text type="meta">{sender().address}</Text>
            </Show>
          </>
        )}
      </Show>
    ),
    end: (
      <>
        {parts().peers}
        <Show when={parts().sender()?.choice}>
          {(senders) => (
            <Menu
              variant="ghost"
              icon="chevron-down"
              label={senders().label()}
              disabled={senders().disabled?.()}
              items={choice(props.text.sendFrom, senders())}
            />
          )}
        </Show>
      </>
    ),
  };
  const to: ComposerField = {
    label: props.text.to,
    value: parts().to,
    end: (
      <Show when={!parts().ccShown()}>
        <Button variant="text" disabled={!parts().editable()} onClick={() => parts().showCc()}>
          Cc
        </Button>
        <Text type="meta">·</Text>
        <Button variant="text" disabled={!parts().editable()} onClick={() => parts().showCc()}>
          Bcc
        </Button>
      </Show>
    ),
  };
  const cc: ComposerField = { label: "Cc", value: parts().cc };
  const bcc: ComposerField = { label: "Bcc", value: parts().bcc };
  const subject: ComposerField = { label: props.text.subject, value: parts().subject };
  const fields = (): ComposerField[] => [from, to, ...(parts().ccShown() ? [cc, bcc] : []), subject];
  return (
    <Composer
      variant="fill"
      onWrite={() => parts().focusEnd()}
      label={parts().label()}
      fields={fields()}
      tools={
        <>
          <Show when={parts().tools.formatting()}>
            {(formatting) => (
              <Button
                variant="ghost"
                icon="typography"
                label={formatting().label}
                pressed={formatting().pressed}
                disabled={formatting().disabled}
                onClick={() => formatting().toggle()}
              />
            )}
          </Show>
          <Button
            variant="ghost"
            icon="paperclip"
            label={parts().tools.attach.label()}
            disabled={parts().tools.attach.disabled()}
            onClick={() => parts().tools.attach.run()}
          />
          <Show when={parts().tools.signature()}>
            {(signature) => (
              <Menu
                variant="ghost"
                icon="signature"
                label={signature().label()}
                disabled={signature().disabled?.()}
                items={choice(props.text.signature, signature())}
              />
            )}
          </Show>
          <Show when={parts().tools.calendar()}>
            {(calendar) => (
              <Button
                variant="ghost"
                icon="calendar-plus"
                label={calendar().label}
                disabled={calendar().disabled}
                onClick={() => calendar().run()}
              />
            )}
          </Show>
          <Button
            variant="ghost"
            icon="trash"
            label={parts().discard.label()}
            disabled={parts().discard.disabled()}
            onClick={() => parts().discard.run()}
          />
          {/* what the mockup's bar does not show (assistant, preview, options) waits here, after its own tools */}
          <Menu variant="ghost" icon="dots" label={parts().tools.more.label()} items={parts().tools.more.items()} />
          {/* Send later beside the tools, as the mockup has it; on the phone its symbol alone keeps the bar one row. */}
          <Show
            when={!phone()}
            fallback={
              <Menu
                variant="ghost"
                icon="clock"
                label={parts().sendLater.label()}
                disabled={parts().sendLater.disabled?.()}
                items={parts().sendLater.items()}
              />
            }
          >
            <Menu variant="secondary" icon="clock" disabled={parts().sendLater.disabled?.()} items={parts().sendLater.items()}>
              {parts().sendLater.label()}
            </Menu>
          </Show>
        </>
      }
      actions={
        <>
          {parts().status}
          <Show when={parts().send.inBar()}>
            <MailComposeSendV2 send={parts().send} />
          </Show>
        </>
      }
    >
      {parts().top}
      {parts().body}
      {parts().hint}
    </Composer>
  );
}

/** Send as the mockup draws it, in the frame's bar or where the host holds it (a phone sheet's head, by the keyboard). */
export function MailComposeSendV2(props: { send: MailComposeFrameSend }) {
  return (
    <Button
      variant="primary"
      icon="send"
      busy={props.send.busy()}
      disabled={props.send.disabled()}
      title={props.send.blocked() ?? undefined}
      onClick={() => props.send.run()}
    >
      {props.send.label()}
    </Button>
  );
}
