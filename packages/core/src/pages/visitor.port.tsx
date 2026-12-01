import { For, type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/core-besucherseiten-v2 v3 (MOCKUP-PORT STANDARD, 29.11.): the task of a Core
 * visitor page (sign-in, consent, password, pairing) as the mockup's own markup, styled by `styles/visitor.port.css`
 * under `.core-visit`. It stands in the Empfang frame (`MinimalLayout reception`); the controls (fields, buttons, the
 * kind of account) come from @k2b/ui and stand in its slots.
 */

/** A link of the page: its words and its address. */
export type VisitLink = { label: string; href: string };

/**
 * The task: its heading (the page's `h1`), one sentence under it, or a done state in its place (a green check, such as
 * "Du bist abgemeldet."), and the task's parts in the order the mockup gives them.
 */
export const VisitTask = (props: { title: JSX.Element; lede?: JSX.Element; ok?: string; head?: JSX.Element; children?: JSX.Element }) => (
  <section class="core-visit" aria-labelledby="core-visit-title">
    {props.head}
    <h1 id="core-visit-title" class="cv-title">
      {props.title}
    </h1>
    <Show
      when={props.ok}
      fallback={
        <Show when={props.lede}>
          <p class="cv-lede">{props.lede}</p>
        </Show>
      }
    >
      {(ok) => (
        <p class="cv-lede" data-ok="" role="status">
          <i class="ti ti-circle-check" aria-hidden="true" />
          <span>{ok()}</span>
        </p>
      )}
    </Show>
    {props.children}
  </section>
);

/**
 * A part of the task 20 px under the one before it (12 px with `small`), such as the kind of account or a form; with
 * `print` it is what prints of the page, such as a legal text.
 */
export const VisitGap = (props: { small?: boolean; print?: boolean; children: JSX.Element }) => (
  <div class="cv-gap" data-small={props.small ? "" : undefined} data-print-region={props.print ? "" : undefined}>
    {props.children}
  </div>
);

/** The fields of a form, 16 px apart. */
export const VisitFields = (props: { children: JSX.Element }) => <div class="cv-fields">{props.children}</div>;

/** The deed of the task: its button over the column's whole width, 20 px under the fields. */
export const VisitAction = (props: { children: JSX.Element }) => <div class="cv-action">{props.children}</div>;

/** The other ways in under the form: "oder" between two lines, then the ways side by side in equal parts. */
export const VisitAlternatives = (props: { or: string; children: JSX.Element }) => (
  <>
    {/* a drawn divider around the word, not a line between parts */}
    <div class="cv-or" data-k2-figure="">
      {props.or}
    </div>
    <div class="cv-alts">{props.children}</div>
  </>
);

/** The quiet links at the end of the task, a middle dot between them, such as help with signing in. */
export const VisitHelp = (props: { links: readonly VisitLink[] }) => (
  <Show when={props.links.length > 0}>
    <p class="cv-help">
      <For each={props.links}>
        {(link, index) => (
          <>
            <Show when={index() > 0}>
              <span class="cv-dot" aria-hidden="true">
                ·
              </span>
            </Show>
            <a href={link.href}>{link.label}</a>
          </>
        )}
      </For>
    </p>
  </Show>
);

/** One quiet way out of the task, centred under its deed, such as back to the sign-in; `back` adds the arrow. */
export const VisitQuiet = (props: {
  href: string;
  back?: boolean;
  onClick?: JSX.EventHandler<HTMLAnchorElement, MouseEvent>;
  children: JSX.Element;
}) => (
  <div class="cv-quiet">
    {/* a native listener, not a delegated one: the link works in any document it is rendered into */}
    <a href={props.href} on:click={props.onClick}>
      <Show when={props.back}>
        <i class="ti ti-arrow-left" aria-hidden="true" />
      </Show>
      {props.children}
    </a>
  </div>
);

/** A code to compare, large and in groups of three, with its label over it and what to do under it; `xl` for pairing. */
export const VisitCode = (props: { label: string; code: string; hint?: string; xl?: boolean }) => (
  <div class="cv-gap" role="status" aria-live="polite">
    <p class="cv-fig-label">{props.label}</p>
    {/* the groups stand apart by space alone, so the code reads and copies as one */}
    <p class="cv-code" data-xl={props.xl ? "" : undefined}>
      <For each={props.code.match(/.{1,3}/g) ?? [props.code]}>{(group) => <span>{group}</span>}</For>
    </p>
    <Show when={props.hint}>
      <p class="cv-code-hint">{props.hint}</p>
    </Show>
  </div>
);

/** A line that waits for something elsewhere, such as the app: a turning ring before its words. */
export const VisitWaiting = (props: { children: JSX.Element }) => (
  <p class="cv-waiting">
    <span class="cv-ring" aria-hidden="true" />
    {props.children}
  </p>
);

/** A quiet sentence of the task, such as what a shared workstation remembers. */
export const VisitNote = (props: { children: JSX.Element }) => <p class="cv-note">{props.children}</p>;

/** A document the visitor reads before agreeing: its mark, its name, a quiet line, opened in a new tab. */
export type VisitDoc = { mark: JSX.Element; name: string; meta: string; href: string };

/** The documents of a task one under the other, the last without a line. */
export const VisitDocs = (props: { docs: readonly VisitDoc[] }) => (
  <div class="cv-gap cv-rows">
    <For each={props.docs}>
      {(doc) => (
        <a class="cv-row" href={doc.href} target="_blank" rel="noopener">
          {doc.mark}
          <span class="cv-row-text">
            <span class="cv-row-name">{doc.name}</span>
            <span class="cv-row-meta">{doc.meta}</span>
          </span>
          <i class="ti ti-arrow-up-right" aria-hidden="true" />
        </a>
      )}
    </For>
  </div>
);

/** The sign of a document, 32 px: its symbol in its colour on a tint of it (on a changed document's tint, on the surface). */
export const VisitMark = (props: { icon: string; color: string }) => (
  <span class="cv-mark" style={{ color: props.color }} aria-hidden="true">
    <i class={`ti ti-${props.icon}`} />
  </span>
);

/** A document that changed since the visitor agreed: when it changed, what the operator says is new, and where to read it. */
export type VisitChange = {
  icon: string;
  /** The document's data colour, for its symbol. */
  color: string;
  name: string;
  /** When it changed, such as "Geändert am 28. November 2026". */
  when: string;
  /** The quiet rest of the line, such as how long it reads. */
  meta: string;
  /** "Das ist neu:" over the points, when there are points. */
  intro: string;
  points: readonly string[];
  read: VisitLink;
};

/** The documents of a consent after a change: each changed one on its tint with what is new, the unchanged ones below. */
export const VisitChangedDocs = (props: { changed: readonly VisitChange[]; unchanged: readonly VisitDoc[] }) => (
  <div class="cv-gap">
    <For each={props.changed}>
      {(doc) => (
        <div class="cv-changed">
          <div class="cv-changed-head">
            <VisitMark icon={doc.icon} color={doc.color} />
            <span class="cv-row-text">
              <span class="cv-row-name">{doc.name}</span>
              <span class="cv-row-meta">
                <span class="cv-changed-when">{doc.when}</span>
                {doc.meta ? ` · ${doc.meta}` : ""}
              </span>
            </span>
          </div>
          <div class="cv-changed-body">
            <Show when={doc.points.length}>
              {doc.intro}
              <ul>
                <For each={doc.points}>{(point) => <li>{point}</li>}</For>
              </ul>
            </Show>
            <a href={doc.read.href} target="_blank" rel="noopener">
              {doc.read.label}
              <i class="ti ti-arrow-up-right" aria-hidden="true" />
            </a>
          </div>
        </div>
      )}
    </For>
    <Show when={props.unchanged.length}>
      <div class="cv-rows">
        <For each={props.unchanged}>
          {(doc) => (
            <a class="cv-row" href={doc.href} target="_blank" rel="noopener">
              {doc.mark}
              <span class="cv-row-text">
                <span class="cv-row-name">{doc.name}</span>
                <span class="cv-row-meta">{doc.meta}</span>
              </span>
              <i class="ti ti-arrow-up-right" aria-hidden="true" />
            </a>
          )}
        </For>
      </div>
    </Show>
  </div>
);

/** A sentence with one part of it in the text's strong colour, such as the address a link was sent to. */
export const VisitEmphasis = (props: { text: string; part: string }) => {
  const at = () => props.text.indexOf(props.part);
  return (
    <Show when={at() >= 0} fallback={props.text}>
      {props.text.slice(0, at())}
      <b>{props.part}</b>
      {props.text.slice(at() + props.part.length)}
    </Show>
  );
};

/**
 * How strong a new password is, under its field: five steps, as many filled as it is strong, in the tone of its word
 * (good, fair, weak), and the advice beside the word; never a colour alone.
 */
export const VisitStrength = (props: { steps: number; tone: "ok" | "warn" | "bad" | "none"; word?: string; advice: string }) => (
  <div class="cv-strength" data-tone={props.tone}>
    <div class="cv-meter" aria-hidden="true">
      <For each={[0, 1, 2, 3, 4]}>{(step) => <i data-on={step < props.steps ? "" : undefined} />}</For>
    </div>
    <p class="cv-strength-line" aria-live="polite">
      <span>{props.advice}</span>
      <Show when={props.word}>
        <b>{props.word}</b>
      </Show>
    </p>
  </div>
);

/** A hint on a blue tint, without an edge, with its sign: what the visitor may want to know, such as a missing email. */
export const VisitInfo = (props: { icon: string; children: JSX.Element }) => (
  <div class="cv-gap cv-info" role="note">
    <i class={`ti ti-${props.icon}`} aria-hidden="true" />
    <div>{props.children}</div>
  </div>
);

/** Where a task of steps stands: a short bar per step, the ones done filled, and the step's words. */
export const VisitSteps = (props: { total: number; done: number; label: string }) => (
  <div class="cv-steps">
    <For each={Array.from({ length: props.total }, (_, index) => index)}>
      {(index) => <i data-on={index < props.done ? "" : undefined} aria-hidden="true" />}
    </For>
    <span>{props.label}</span>
  </div>
);

/** A QR code beside what to do with it (under it on the phone): the code on white, the words and their deeds. */
export const VisitQr = (props: { label: string; svg: string; children: JSX.Element }) => (
  <div class="cv-qr-wrap">
    <img class="cv-qr" alt={props.label} width="148" height="148" src={`data:image/svg+xml,${encodeURIComponent(props.svg)}`} />
    <div>{props.children}</div>
  </div>
);
