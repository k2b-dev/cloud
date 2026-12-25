import { Button, Facts, Field, Input, Notice, Section, TagsInput, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import type { Site } from "../../site";
import { emailLink, recipients } from "./link";
import { mailtoMessages } from "./messages";

export default function MailtoGenerator(props: { site: Site }) {
  const locale = useLocale();
  const t = () => mailtoMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const [to, setTo] = createSignal("");
  // what is wrong with an address is said once the person left the field, not while they type it
  const [left, setLeft] = createSignal(false);
  // several addresses each, one tag per address
  const [cc, setCc] = createSignal<string[]>([]);
  const [bcc, setBcc] = createSignal<string[]>([]);
  const [subject, setSubject] = createSignal("");
  const [body, setBody] = createSignal("");
  const link = createMemo(() =>
    emailLink({ to: to(), cc: cc(), bcc: bcc(), subject: subject(), body: body() }, (address) => t().emailLinkLabel({ to: address })),
  );
  const toError = () => (left() && to().trim() && !recipients(to()) ? t().toInvalid : undefined);
  const open = () => ({ label: t().openInMailClient, icon: "external-link", href: link()?.href, disabled: !link() });
  return (
    <ToolScreen
      site={props.site}
      primary={open()}
      end={
        <Button variant="primary" icon="external-link" floats href={link()?.href} disabled={!link()}>
          {t().openInMailClient}
        </Button>
      }
    >
      <ToolPane
        lead="input"
        scrollKey="tools-mailto"
        label={w().result}
        input={
          <>
            {/* a notice is a band from edge to edge, so it stands before the measured section */}
            <Notice tone="warn">{t().noticeReplyTo}</Notice>
            <Section icon="cursor-text" title={w().input} measure>
              <Field label={t().toLabel} hint={t().toDescription} error={toError()}>
                <Input
                  type="email"
                  icon="mail"
                  placeholder={t().toPlaceholder}
                  value={to()}
                  onInput={setTo}
                  onCommit={() => setLeft(true)}
                />
              </Field>
              <Field label="CC" hint={t().ccDescription} optional={w().optional}>
                <TagsInput type="email" placeholder={t().ccPlaceholder} value={cc()} onChange={setCc} />
              </Field>
              <Field label="BCC" hint={t().bccDescription} optional={w().optional}>
                <TagsInput type="email" placeholder={t().bccPlaceholder} value={bcc()} onChange={setBcc} />
              </Field>
              <Field label={t().subjectLabel} hint={t().subjectDescription} optional={w().optional}>
                <Input placeholder={t().subjectPlaceholder} value={subject()} onInput={setSubject} />
              </Field>
              <Field label={t().bodyLabel} hint={t().bodyDescription} optional={w().optional}>
                <Input multiline placeholder={t().bodyPlaceholder} value={body()} onInput={setBody} />
              </Field>
            </Section>
          </>
        }
        result={
          <Section icon="link" title={w().result} summary={link() ? undefined : w().nothingYet} measure>
            <Show when={link()}>
              {(made) => (
                <Facts
                  items={[
                    { label: t().mailtoLink, value: made().href, mono: true, copy: made().href },
                    { label: "Markdown", value: made().markdown, mono: true, copy: made().markdown },
                    { label: "HTML", value: made().html, mono: true, copy: made().html },
                  ]}
                />
              )}
            </Show>
          </Section>
        }
      />
    </ToolScreen>
  );
}
