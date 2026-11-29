import { For, type JSX, Show } from "solid-js";

/*
 * PORT (MOCKUP-PORT STANDARD, 29.11.): the reader's markup from the approved mockup cloud-dev/m-mail-v2 v2
 * (index.html: readerHead, thread, msg, note), styled by `styles/mail-reader.port.css` under `.mail-rp`. These parts
 * draw only; every deed (buttons, menus, notices) comes in from the reader as a slot, so they import nothing of v2 and
 * the reader places them inside its Canvas.
 */

/** The mockup's faces: a colour of ten, picked by the name, and two initials. */
const FACE_COLOURS = ["#0e7490", "#7c3aed", "#c2410c", "#15803d", "#be185d", "#1d4ed8", "#a16207", "#0f766e", "#9333ea", "#b91c1c"];
const faceColour = (name: string) => FACE_COLOURS[[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % FACE_COLOURS.length];
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

export function Face(props: { name: string; size?: "s18" | "s22" }) {
  return (
    <span class={props.size ? `av ${props.size}` : "av"} style={{ "--h": faceColour(props.name) }} aria-hidden="true">
      {initials(props.name)}
    </span>
  );
}

/** A fact of the head; `dot` puts a state's dot before its words, as the mockup's "Stand". */
export type ReaderFact = { label: string; value: JSX.Element; dot?: "ok" | "warn" };

/** The head: the conversation's name and where it stands, its deeds at the end, its facts under them. */
export function ReaderHead(props: { title: string; meta: string; actions: JSX.Element; facts: ReaderFact[] }) {
  return (
    <div class="mail-rp ohead">
      <div class="orow">
        <div class="oname">
          <h1 title={props.title}>{props.title}</h1>
          <p class="ometa">{props.meta}</p>
        </div>
        <div class="hacts">{props.actions}</div>
      </div>
      <Show when={props.facts.length > 0}>
        <dl class="facts">
          <For each={props.facts}>
            {(fact) => (
              <div>
                <dt>{fact.label}</dt>
                <dd>
                  <Show when={fact.dot}>{(dot) => <span class={`dot ${dot()}`} aria-hidden="true" />}</Show>
                  {fact.value}
                </dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
    </div>
  );
}

export type ReaderAttachment = { name: string; size: string; href: string; icon: string };

/**
 * One message: its face, who wrote it to whom, when, and its deeds; what its delivery or the security check says;
 * its text; its files.
 */
export function ReaderMessage(props: {
  label: string;
  name: string;
  address: string;
  time: string;
  end: JSX.Element;
  notices?: JSX.Element;
  body: JSX.Element;
  attachments: ReaderAttachment[];
  attachmentsLabel: string;
  more?: { label: string; onClick: () => void } | undefined;
}) {
  return (
    <article class="msg" aria-label={props.label}>
      <div class="mh">
        <Face name={props.name} />
        <span class="nm">{props.name}</span>
        <span class="addr">{props.address}</span>
        <span class="t">{props.time}</span>
        <span class="end">{props.end}</span>
      </div>
      <Show when={props.notices}>
        <div class="mnotes">{props.notices}</div>
      </Show>
      <div class="body">{props.body}</div>
      <Show when={props.attachments.length > 0}>
        <div class="att" role="list" aria-label={props.attachmentsLabel}>
          <For each={props.attachments}>
            {(file) => (
              <a class="file" role="listitem" href={file.href}>
                <i class={`ti ti-${file.icon}${file.icon === "file-type-pdf" ? " pdf" : ""}`} aria-hidden="true" />
                <span>
                  {file.name}
                  <small>{file.size}</small>
                </span>
              </a>
            )}
          </For>
          <Show when={props.more}>
            {(more) => (
              <button type="button" class="all" onClick={() => more().onClick()}>
                {more().label}
              </button>
            )}
          </Show>
        </div>
      </Show>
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
