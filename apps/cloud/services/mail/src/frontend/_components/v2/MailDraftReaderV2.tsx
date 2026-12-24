import { Approvals } from "@k2b/cloud/approvals/ui";
import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import { toast } from "@k2b/ui";
import { Avatar, Button, Canvas, Empty, Icon, Illustration, Pane, Prose, Section } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import type { MailDraft } from "../../../contracts";
import { readApiError } from "../api-response";
import MailDraftRecoveryNotice from "../MailDraftRecoveryNotice";
import { openInMailbox } from "../mail-compose-route";
import { openDraftWindow } from "../mail-compose-windows";
import { type ReaderAttachment, type ReaderFact, ReaderHead, ReaderMessage } from "./MailboxPort";

/*
 * PORT (MOCKUP-PORT STANDARD): a draft as the approved mockup cloud-dev/m-mail-v2 v2 shows it ("05 Entwurf"), in the
 * mailbox's reader place beside the Drafts list: the reader's tinted head with the subject, who wrote it and when, and its
 * facts (Stand, Schreibt, Deine Rechte), its one deed and x, then the draft as one message (to whom, its text, its
 * files). The parts come from `MailboxPort`, styled by `styles/mailbox.port.css`.
 */

/** One fact of the draft's head: its words, with a state's dot or the face of a person before them. */
/** `wide`: only where the head has room for more than one row of facts (not on the phone, as the reader's head). */
export type MailDraftFact = { label: string; value: string; dot?: "ok" | "warn"; face?: string; icon?: string; wide?: boolean };

/** The head's one deed: a way (edit the draft, open the message it became) or taking it over as a new message. */
export type MailDraftDeed =
  | { kind: "link"; label: string; icon: string; href: string }
  | {
      kind: "copy";
      label: string;
      /** The draft read here and the mailbox the new draft goes to (public ids); none when the person may write nowhere. */
      source: { mailboxId: string; draftId: string };
      targetMailboxId: string | null;
      /** Why the deed is not available, said on it. */
      reason?: string;
      failed: string;
    };

/** What the reader shows of a draft, read once on the server (`loadMailDraftReader`). Plain data: it crosses into the island. */
export type MailDraftReaderData = {
  /** The draft's public id, as the address's `draftView` names it. */
  draftId: string;
  subject: string;
  /** Who wrote the draft and when it last changed ("Entwurf von Jan Kroll · zuletzt Mi., 17:20"). */
  meta: string;
  facts: MailDraftFact[];
  /** Whose face the message shows, and to whom it goes: every recipient whole (To in the head, Cc and Bcc below it). */
  message: { face: string; to: string; copies: string[] };
  /** The text as Mail sends it: the send path's own Markdown HTML (sanitized on the server), or plain text. */
  body: { html: string } | { text: string } | null;
  attachments: ReaderAttachment[];
  deed?: MailDraftDeed;
  recovery?: { revision: number; currentActor: { kind: "user" | "service_account"; id: string } };
  /** What waits for a decision on this draft (the platform's approvals), before its text. */
  approvals?: { link: string; initial: ApprovalPage };
  /** A review whose version is gone: that in the draft's place, with the way to the draft as it is now in its sentence. */
  changed?: { title: string; text: string; current: { label: string; href: string } };
  /** Where the x and the phone's way back lead: the Drafts list, as it was. */
  list: { label: string; href: string };
  text: { attachments: string; noMessageBody: string; to: string; close: string; approvals: string };
};

const facts = (items: MailDraftFact[]): ReaderFact[] =>
  items.map((fact) => ({
    label: fact.label,
    ...(fact.dot ? { dot: fact.dot } : {}),
    ...(fact.wide ? { wide: true } : {}),
    value: (
      <>
        <Show when={fact.face}>{(name) => <Avatar name={name()} decorative />}</Show>
        <Show when={fact.icon}>{(icon) => <Icon name={icon()} />}</Show>
      </>
    ),
    text: fact.value,
  }));

/** Takes the draft over as a new own draft in a mailbox the person may write in, and opens its window there. */
const copyDraft = async (deed: Extract<MailDraftDeed, { kind: "copy" }>, currentMailboxId: string, idempotencyKey: string) => {
  const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"].copy.$post({
    param: { mailboxId: deed.source.mailboxId, draftId: deed.source.draftId },
    json: { targetMailboxId: deed.targetMailboxId ?? "", idempotencyKey },
  });
  if (!response.ok) throw new Error(await readApiError(response, deed.failed));
  const created = (await response.json()) as MailDraft;
  if (created.mailboxId !== currentMailboxId) return openInMailbox(created);
  openDraftWindow(created.id, { mailboxId: created.mailboxId, initialDraft: created, fresh: true });
};

/**
 * A draft in the mailbox's reader place on UI v2 (the mockup's "Entwurf"): where it stands, who writes it, what the
 * person may do with it, what waits for a decision on it, then the draft as a message with every recipient, its text as
 * it goes out, and its files. Nothing here changes the draft; its deed takes it over, edits it or opens what it became.
 */
export function MailDraftReaderV2(props: { draft: MailDraftReaderData; mailboxId: string }) {
  const d = () => props.draft;
  const [copying, setCopying] = createSignal(false);
  // One take-over, one key: a retry after a lost answer sends the same key, so the server returns the copy it already
  // made instead of a second one; only a copy that arrived starts a new key.
  let takeOverKey: string | undefined;
  const run = async (deed: Extract<MailDraftDeed, { kind: "copy" }>) => {
    if (copying()) return;
    setCopying(true);
    takeOverKey ??= crypto.randomUUID();
    try {
      await copyDraft(deed, props.mailboxId, takeOverKey);
      takeOverKey = undefined;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : deed.failed);
    } finally {
      setCopying(false);
    }
  };
  const deed = (iconOnly: boolean) => (
    <Show when={d().deed}>
      {(current) => {
        const value = current();
        if (value.kind === "link")
          return iconOnly ? (
            <Button variant="ghost" icon={value.icon} label={value.label} href={value.href} />
          ) : (
            <Button icon={value.icon} href={value.href}>
              {value.label}
            </Button>
          );
        const unavailable = !value.targetMailboxId;
        // a deed the person cannot use says why, on itself and to assistive technology
        const name = value.reason ? `${value.label}: ${value.reason}` : undefined;
        return iconOnly ? (
          <Button
            variant="ghost"
            icon="copy"
            label={name ?? value.label}
            disabled={unavailable}
            busy={copying()}
            onClick={() => void run(value)}
          />
        ) : (
          <Button icon="copy" label={name} title={value.reason} disabled={unavailable} busy={copying()} onClick={() => void run(value)}>
            {value.label}
          </Button>
        );
      }}
    </Show>
  );
  return (
    <Pane
      detail
      label={d().subject}
      back={{ label: d().list.label, href: d().list.href }}
      head={
        <Canvas label={d().subject}>
          <ReaderHead
            title={d().subject}
            meta={d().meta}
            actions={deed(false)}
            phoneActions={deed(true)}
            close={<Button variant="ghost" icon="x" label={d().text.close} href={d().list.href} closes />}
            facts={d().changed ? [] : facts(d().facts)}
          />
        </Canvas>
      }
    >
      <Show
        when={!d().changed}
        fallback={
          <Empty
            illustration={<Illustration name="preview" />}
            title={d().changed?.title}
            text={d().changed?.text ?? ""}
            inlineAction={{ label: d().changed?.current.label ?? "", href: d().changed?.current.href ?? "" }}
          />
        }
      >
        <Show when={d().recovery}>
          {(recovery) => (
            <MailDraftRecoveryNotice
              mailboxId={props.mailboxId}
              draftId={d().draftId}
              revision={recovery().revision}
              currentActor={recovery().currentActor}
              onOpen={(opened) => openDraftWindow(opened.id, { mailboxId: props.mailboxId, initialDraft: opened, fresh: true })}
            />
          )}
        </Show>
        <Show when={d().approvals}>
          {(approvals) => (
            // k2b-ui gap: the platform's approval list is still v1 (`@k2b/cloud/approvals/ui`); `@k2b/cloud/approvals/v2`
            // (#4200) replaces it. It stands at the page's text edge, as on Core's activity.
            <Section title={d().text.approvals}>
              <Canvas label={d().text.approvals}>
                <div style={{ padding: "0 var(--k2-edge, 20px)" }}>
                  <Approvals app="mail" link={approvals().link} initial={approvals().initial} />
                </div>
              </Canvas>
            </Section>
          )}
        </Show>
        <Canvas label={d().subject}>
          <div class="mail-rp thread draft">
            <ReaderMessage
              label={d().subject}
              name={d().text.to}
              face={<Avatar name={d().message.face} />}
              address={d().message.to}
              recipients={d().message.copies}
              time=""
              end={undefined}
              body={
                <Show when={d().body} fallback={<Prose>{d().text.noMessageBody}</Prose>}>
                  {(body) => {
                    const value = body();
                    return "html" in value ? (
                      <Prose>
                        {/* sanitized on the server by the send path's own renderer; its blocks keep Prose's gap */}
                        <div style={{ display: "contents" }} innerHTML={value.html} />
                      </Prose>
                    ) : (
                      <Prose>
                        <p style={{ "white-space": "pre-wrap" }}>{value.text}</p>
                      </Prose>
                    );
                  }}
                </Show>
              }
              attachments={d().attachments}
              attachmentsLabel={d().text.attachments}
            />
          </div>
        </Canvas>
      </Show>
    </Pane>
  );
}
