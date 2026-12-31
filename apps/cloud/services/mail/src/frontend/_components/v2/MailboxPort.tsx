import { Link, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { For, type JSX, Show } from "solid-js";

/*
 * PORT (MOCKUP-PORT STANDARD, 29.11.): the reader's markup from the approved mockup cloud-dev/m-mail-v2 v2
 * (index.html: readerHead, thread, msg, note), styled by `styles/mail-reader.port.css` under `.mail-rp`. These parts
 * draw only; every deed (buttons, menus, notices) comes in from the reader as a slot, so they import nothing of v2 and
 * the reader places them inside its Canvas.
 */

/**
 * The list's one head row during a search (cloud-dev/mail-v3-study v3, V6): how many hits, quietly for what and where,
 * and at its end the way back to the list the search started from.
 */
export function SearchHead(props: {
  hits: string;
  scope: string;
  reset: { label: string; href: string; onNavigate: (nav: LinkNavigateEvent) => void | Promise<void> };
}) {
  return (
    <div class="mail-rp mhero msearch">
      <b class="hits">{props.hits}</b>
      <span class="scope">{props.scope}</span>
      <Link class="reset" href={props.reset.href} replace onNavigate={props.reset.onNavigate}>
        {props.reset.label}
      </Link>
    </div>
  );
}

/** A fact of the head; `dot` puts a state's dot before its words, as the mockup's "Stand". */
/**
 * A fact of the head; `dot` puts a state's dot before its words, as the mockup's "Stand"; `wide` keeps it off the phone,
 * whose head shows one row of facts (the mockup's Stand, Zuständig, Tags).
 */
/** `text`: words after the value's signs that end with "…" where the fact has no room, whole in the hint (a draft's facts). */
export type ReaderFact = { label: string; value: JSX.Element; text?: string; dot?: "ok" | "warn"; wide?: boolean };

/**
 * The head: the conversation's name and where it stands, its deeds at the end, its facts under them. On the phone it is
 * one row: the name, then `phoneActions` (Erledigt as its sign, and "…", which holds the rest there).
 */
export function ReaderHead(props: {
  title: string;
  meta: string;
  actions: JSX.Element;
  phoneActions: JSX.Element;
  close: JSX.Element;
  facts: ReaderFact[];
}) {
  return (
    <div class="mail-rp ohead">
      <div class="orow">
        <div class="oname">
          <h1 title={props.title}>{props.title}</h1>
          <p class="ometa">{props.meta}</p>
        </div>
        <div class="hacts">
          <span class="wide">{props.actions}</span>
          <span class="narrow">{props.phoneActions}</span>
          {/* on the phone the way back of the pane takes the close's place */}
          <span class="close">{props.close}</span>
        </div>
      </div>
      <Show when={props.facts.length > 0}>
        <dl class="facts">
          <For each={props.facts}>
            {(fact) => (
              <div class={fact.wide ? "wide" : undefined}>
                <dt>{fact.label}</dt>
                <dd>
                  <Show when={fact.dot}>{(dot) => <span class={`dot ${dot()}`} aria-hidden="true" />}</Show>
                  {fact.value}
                  <Show when={fact.text}>
                    {(text) => (
                      <span class="fv" title={text()}>
                        {text()}
                      </span>
                    )}
                  </Show>
                </dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
    </div>
  );
}

/** A file; one without `href` (a file the send adds, such as the mailbox's logo) shows without a download. */
export type ReaderAttachment = { name: string; size: string; href?: string; open?: () => void; image?: boolean; icon: string };

/**
 * One message: its face, who wrote it to whom, when, and its deeds; what its delivery or the security check says;
 * its text; its files.
 */
export function ReaderMessage(props: {
  label: string;
  messageId?: string;
  marked?: boolean;
  mine?: boolean;
  reference?: JSX.Element;
  team?: string;
  destination?: string;
  name: string;
  /** The face of who wrote it, the same as in the list (the reader passes v2's Avatar). */
  face: JSX.Element;
  address: JSX.Element;
  /**
   * Further recipient lines under the head ("Cc …", "Bcc …"). With them, as on a draft, every recipient stands whole:
   * the address wraps instead of ending with "…", so each one can be checked before it goes out.
   */
  recipients?: string[];
  time: string;
  end: JSX.Element;
  notices?: JSX.Element;
  body: JSX.Element;
  attachments: ReaderAttachment[];
  attachmentsLabel: string;
  /** What stands under the files while they still load, or when they could not be loaded. */
  attachmentsState?: JSX.Element;
}) {
  return (
    <article
      class="msg"
      data-letter={props.messageId}
      data-highlight={props.marked ? "" : undefined}
      data-mine={props.mine ? "" : undefined}
      tabindex={props.messageId ? -1 : undefined}
      aria-label={props.label}
      data-whole={props.recipients ? "" : undefined}
    >
      <div class="mh">
        {props.face}
        <span class="nm">
          {props.name}
          <Show when={props.team}>
            <span class="mail-team">{props.team}</span>
          </Show>
        </span>
        <Show when={props.destination}>
          <span class="mail-dest">{props.destination}</span>
        </Show>
        <span class="addr">{props.address}</span>
        <span class="t">{props.time}</span>
        <span class="end">{props.end}</span>
      </div>
      <For each={props.recipients ?? []}>{(line) => <p class="rcpt">{line}</p>}</For>
      <Show when={props.notices}>
        <div class="mnotes">{props.notices}</div>
      </Show>
      {props.reference}
      <div class="body">{props.body}</div>
      <Show when={props.attachments.length > 0}>
        <div class="att" role="group" aria-label={props.attachmentsLabel}>
          <For each={props.attachments}>
            {(file) => {
              const inner = (
                <>
                  <i class={`ti ti-${file.icon}${file.icon === "file-type-pdf" ? " pdf" : ""}`} aria-hidden="true" />
                  <span>
                    {file.name}
                    <Show when={file.size}>
                      <small>{file.size}</small>
                    </Show>
                  </span>
                </>
              );
              return (
                <Show when={file.href} fallback={<span class="file">{inner}</span>}>
                  {(href) => (
                    <Link class="file" href={href()} viewTransition={false} onNavigate={file.open}>
                      <Show when={file.image}>
                        <img
                          loading="lazy"
                          decoding="async"
                          alt=""
                          src={`${href()}?inline=true`}
                          onError={(event) => {
                            event.currentTarget.hidden = true;
                          }}
                        />
                      </Show>
                      {inner}
                    </Link>
                  )}
                </Show>
              );
            }}
          </For>
        </div>
      </Show>
      {props.attachmentsState}
    </article>
  );
}

/** A note of the team: who wrote it and when, its own deeds, its words; a deleted one says only who deleted it. */
export function ReaderNote(props: {
  title: string;
  gone?: boolean;
  mine?: boolean;
  face?: JSX.Element;
  by?: string;
  time?: string;
  actions?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <div class={props.gone ? "note gone" : "note"} role="note" data-mine={props.mine ? "" : undefined}>
      {props.face}
      <div class="nh">
        <b>
          <i class="ti ti-note" aria-hidden="true" /> {props.title}
        </b>
        <Show when={props.time}>
          <span>{props.time}</span>
        </Show>
      </div>
      <Show when={props.children}>
        <div class="bt">{props.children}</div>
      </Show>
      <Show when={props.by}>
        <span class="by">{props.by}</span>
      </Show>
      <Show when={props.actions}>{(actions) => <span class="deeds">{actions()}</span>}</Show>
    </div>
  );
}
