import type { JSX } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/core-besucherseiten-v2, motifs 24 (anhang-entsperren) and 25 (anhang-bereit),
 * Empfang direction A (MOCKUP-PORT STANDARD): the task of the page before a password-protected attachment downloads,
 * as the mockup's own markup, styled by `styles/public-attachment.port.css` under `.mp-task`. The page places it in
 * the visitor frame and hands in the @k2b/ui parts it lays out (the field, the buttons), so this file holds only
 * layout.
 */

/** What the page says about the attachment: the sign of its kind in its colour, its name, and one quiet line. */
export type AttachmentFile = { icon: string; color?: string; name: string; meta: string };

/** The attachment: its sign, its name and one quiet line ("1,2 MB · Anhang einer E-Mail"). */
function AttachmentHead(props: AttachmentFile) {
  return (
    <div class="mp-head">
      <span class="mp-mark" style={props.color ? { "--mp-c": props.color } : undefined} aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <div class="mp-grow">
        <h1 id="mp-task-title">{props.name}</h1>
        <p class="mp-meta">{props.meta}</p>
      </div>
    </div>
  );
}

/** Before it downloads: the sentence of what to do, then the password and the one action across the column. */
export function AttachmentUnlock(props: { file: AttachmentFile; lede: string; field: JSX.Element; submit: JSX.Element }) {
  return (
    <section class="mp-task" aria-labelledby="mp-task-title">
      <AttachmentHead {...props.file} />
      <p class="mp-lede mp-gap">{props.lede}</p>
      <form method="post" class="mp-form">
        {props.field}
        <div class="mp-wide mp-gap">{props.submit}</div>
      </form>
    </section>
  );
}

/** Unlocked: what happened, the download across the column, and what to do when it does not start by itself. */
export function AttachmentReady(props: { file: AttachmentFile; done: string; download: JSX.Element; hint: string }) {
  return (
    <section class="mp-task" aria-labelledby="mp-task-title">
      <AttachmentHead {...props.file} />
      <p class="mp-lede mp-ok mp-gap" role="status">
        <i class="ti ti-circle-check" aria-hidden="true" />
        <span>{props.done}</span>
      </p>
      <div class="mp-wide mp-gap">{props.download}</div>
      <p class="mp-hint">{props.hint}</p>
    </section>
  );
}

/** A link that cannot be used (gone, or too many tries): its sign, what happened and what the visitor can do. */
export function AttachmentStop(props: { icon: string; title: string; text: string }) {
  return (
    <section class="mp-task" aria-labelledby="mp-task-title">
      <span class="mp-mark" data-size="l" data-tone="quiet" aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <h1 id="mp-task-title" class="mp-stop-title">
        {props.title}
      </h1>
      <p class="mp-lede">{props.text}</p>
    </section>
  );
}
