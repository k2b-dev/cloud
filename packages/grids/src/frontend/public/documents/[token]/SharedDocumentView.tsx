import { For, type JSX, Show } from "solid-js";

/** What the visitor's page says about a shared file, in words the server already formatted. */
export type SharedDocument = {
  filename: string;
  /** The format in two to four letters, such as `PDF`; it picks the sign. */
  kind?: string;
  /** One sentence: what it is and who shared it ("Rechnung · geteilt von Jonas Kern"). */
  sentence?: string;
  /** "84 kB" */
  size: string;
  /** The day it was issued, "Fr., 27.11.2026". */
  issued: string;
  /** The day the link ends, "Mi., 02.12.". */
  validUntil: string;
  /** How long it still lasts, "noch 4 Tage", or the hour on its last day, "noch bis 18:00". */
  left: string;
  /** The link ends today: its time left is amber. */
  endsToday: boolean;
  downloadHref: string;
};

/** The sign of a format: its symbol in its data colour (the colours of the documents screen). */
const SIGNS: Record<string, { icon: string; color: string }> = {
  PDF: { icon: "file-type-pdf", color: "#dc2626" },
  CSV: { icon: "file-type-csv", color: "#15803d" },
  XML: { icon: "file-type-xml", color: "#c2410c" },
  ZIP: { icon: "file-zip", color: "#71717a" },
};
const signOf = (kind: string | undefined) => SIGNS[kind ?? ""] ?? { icon: "file", color: "#71717a" };

/** The lines of a neutral first page: a title, two lines of address, text, a small table, the total at the end. */
const PAGE = ["title", "sub", "sub-short", "gap", "line", "line", "line-short", "gap", "row", "row", "gap", "total"] as const;

/**
 * The shared file in the Empfang column (cloud-dev/core-besucherseiten-v2 v3, motif 29, ported in
 * `styles/public.port.css` under `.gp-pubdoc`): the file with its sign, its name and one sentence, three facts in
 * words, its first page and the one task, downloading. The frame (the operator's plate, the column, the footer) is
 * `MinimalLayout reception`'s; this is the column's content and nothing else. `download` draws the one action, at the
 * end of the head from 560 px of column and across the column under the head below.
 */
export function SharedDocumentView(props: {
  file: SharedDocument;
  labels: { size: string; issued: string; validUntil: string };
  download: () => JSX.Element;
}): JSX.Element {
  const sign = () => signOf(props.file.kind);
  return (
    <article class="gp-pubdoc">
      <header class="gp-pub-head">
        <span class="gp-pub-mark" style={{ "--gp-c": sign().color }} aria-hidden="true">
          <i class={`ti ti-${sign().icon}`} />
        </span>
        <div>
          <h1>{props.file.filename}</h1>
          <Show when={props.file.sentence}>
            <p>{props.file.sentence}</p>
          </Show>
        </div>
        <div class="gp-pub-acts">{props.download()}</div>
      </header>
      {/* the phone: the one action under the head, across the column */}
      <div class="gp-pub-down">{props.download()}</div>
      {/* three facts in words, in one strip */}
      <dl class="gp-pub-facts">
        <div>
          <dt>{props.labels.size}</dt>
          <dd>{props.file.size}</dd>
        </div>
        <div>
          <dt>{props.labels.issued}</dt>
          <dd>{props.file.issued}</dd>
        </div>
        <div>
          <dt>{props.labels.validUntil}</dt>
          <dd>
            {props.file.validUntil}
            {/* the time left; on its last day in amber */}
            <span data-ends-today={props.file.endsToday ? "" : undefined}>{` · ${props.file.left}`}</span>
          </dd>
        </div>
      </dl>
      {/* a neutral first page, never an embedded PDF viewer; only a PDF has pages (the read has no page count, so
          neither "2 Seiten" nor "Seite 1 von 2") */}
      <Show when={props.file.kind === "PDF"}>
        <div class="gp-pub-prev" aria-hidden="true">
          <div class="gp-pub-a4">
            <For each={PAGE}>
              {(line) =>
                line === "row" ? (
                  <div data-line="row">
                    <span />
                    <span />
                    <span />
                  </div>
                ) : (
                  <div data-line={line} />
                )
              }
            </For>
          </div>
        </div>
      </Show>
    </article>
  );
}

/**
 * A shared link that expired or was revoked, in the Empfang column: the head of the page without its file, one
 * sentence of what happened and what the person can do; no button into nothing.
 */
export function SharedDocumentGone(props: { icon: string; title: string; text: string }): JSX.Element {
  return (
    <article class="gp-pubdoc">
      <header class="gp-pub-head">
        <span class="gp-pub-mark" aria-hidden="true">
          <i class={`ti ti-${props.icon}`} />
        </span>
        <div>
          <h1>{props.title}</h1>
          <p>{props.text}</p>
        </div>
      </header>
    </article>
  );
}
