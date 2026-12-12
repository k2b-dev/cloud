import { createEffect, createSignal, For, type JSX, onCleanup, Show } from "solid-js";

/*
 * PORT (MOCKUP-PORT STANDARD, 29.11.): the reader's markup from the approved mockup cloud-dev/m-mail-v2 v2
 * (index.html: readerHead, thread, msg, note), styled by `styles/mail-reader.port.css` under `.mail-rp`. These parts
 * draw only; every deed (buttons, menus, notices) comes in from the reader as a slot, so they import nothing of v2 and
 * the reader places them inside its Canvas.
 */

/**
 * The list's figure (the mockup's `.mhero`): how many conversations need the person today, and how many wait for an
 * answer. The mockup's 14-day inbound spark is left out on purpose: it answers no question of the inbox. `figure` is
 * "–" while the counts are still cold, so the head keeps its height.
 */
/**
 * The list's one head row during a search (cloud-dev/mail-v3-study v3, V6): how many hits, quietly for what and where,
 * and at its end the way back to the list the search started from.
 */
export function SearchHead(props: { hits: string; scope: string; reset: { label: string; href: string; onOpen: () => void } }) {
  return (
    <div class="mail-rp mhero msearch">
      <b class="hits">{props.hits}</b>
      <span class="scope">{props.scope}</span>
      <a
        class="reset"
        href={props.reset.href}
        onClick={(event) => {
          // a plain click stays in the mailbox; with a modifier the browser opens the list beside
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          props.reset.onOpen();
        }}
      >
        {props.reset.label}
      </a>
    </div>
  );
}

export function ListHero(props: {
  figure: string;
  title: string;
  line?: string | undefined;
  /** Quietly at the row's end, such as "heute 12 erledigt", its number strong (cloud-dev/mail-v3-study v3, V2). */
  aside?: { before: string; value: string; after: string } | undefined;
}) {
  return (
    <div class="mail-rp mhero">
      <span class="fig">{props.figure}</span>
      <span class="what">
        <b>{props.title}</b>
        <Show when={props.line}>
          {(line) => (
            <span>
              <span class="dot warn" aria-hidden="true" /> {line()}
            </span>
          )}
        </Show>
      </span>
      <Show when={props.aside}>
        {(aside) => (
          <span class="aside">
            {aside().before} <b>{aside().value}</b> {aside().after}
          </span>
        )}
      </Show>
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

/**
 * The phone's bar at the foot of an open conversation (the mockup's "Antworten · Später · Archivieren"): it stays at the
 * bottom while the thread scrolls, and the reply opens from it. Only the phone shows it; a wide screen keeps its reply
 * in the thread.
 */
export function ReaderFoot(props: { label: string; children: JSX.Element }) {
  return (
    <div class="mail-rp rfoot" role="toolbar" aria-label={props.label}>
      {props.children}
    </div>
  );
}

/** A file; one without `href` (a file the send adds, such as the mailbox's logo) shows without a download. */
export type ReaderAttachment = { name: string; size: string; href?: string; icon: string };

/**
 * One message: its face, who wrote it to whom, when, and its deeds; what its delivery or the security check says;
 * its text; its files.
 */
export function ReaderMessage(props: {
  label: string;
  name: string;
  /** The face of who wrote it, the same as in the list (the reader passes v2's Avatar). */
  face: JSX.Element;
  address: string;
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
  more?: JSX.Element;
  downloadError?: JSX.Element;
  selected?: boolean;
  addresses?: string[];
}) {
  let article: HTMLElement | undefined;
  const [expanded, setExpanded] = createSignal(false);
  createEffect(() => {
    if (!props.selected) return;
    const frame = requestAnimationFrame(() => article?.scrollIntoView({ block: "start" }));
    onCleanup(() => cancelAnimationFrame(frame));
  });
  return (
    <article
      ref={article}
      data-target={props.selected ? "" : undefined}
      class="msg"
      aria-label={props.label}
      data-whole={props.recipients ? "" : undefined}
    >
      <div class="mh">
        {props.face}
        <span class="nm">{props.name}</span>
        <Show when={props.addresses} fallback={<span class="addr">{props.address}</span>}>
          <button type="button" class="addr" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
            {props.address} <i class="ti ti-chevron-down" aria-hidden="true" />
          </button>
        </Show>
        <span class="t">{props.time}</span>
        <span class="end">{props.end}</span>
      </div>
      <Show when={expanded()}>
        <For each={props.addresses}>{(line) => <p class="rcpt">{line}</p>}</For>
      </Show>
      <For each={props.recipients ?? []}>{(line) => <p class="rcpt">{line}</p>}</For>
      <Show when={props.notices}>
        <div class="mnotes">{props.notices}</div>
      </Show>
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
                    <a class="file" href={href()}>
                      {inner}
                    </a>
                  )}
                </Show>
              );
            }}
          </For>
          {props.more}
        </div>
      </Show>
      {props.downloadError}
    </article>
  );
}

/** A note of the team: who wrote it and when, its own deeds, its words; a deleted one says only who deleted it. */
export function ReaderNote(props: {
  title: string;
  deeds?: { label: string; onClick: () => void }[];
  gone?: boolean;
  children?: JSX.Element;
}) {
  return (
    <div class={props.gone ? "note gone" : "note"} role="note">
      <div class="nh">
        <b>{props.title}</b>
        <Show when={props.deeds?.length}>
          <span class="deeds">
            <For each={props.deeds}>
              {(deed) => (
                <button type="button" onClick={() => deed.onClick()}>
                  {deed.label}
                </button>
              )}
            </For>
          </span>
        </Show>
      </div>
      <Show when={props.children}>{props.children}</Show>
    </div>
  );
}
