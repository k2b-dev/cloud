import { Button, Canvas, Pane, useLocale, Workspace } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { resolvePublicMessages } from "../../messages";
import { PublicGone } from "../../PublicGone";
import { type PublicOrg, PublicTop } from "../../PublicTop";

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
 * A document someone shared by link, for a visitor without an account (mockup `p-pubdoc`, ported in
 * `styles/public.port.css`): who shares it at the top, then the file with its sign, its name and one sentence, three
 * facts in words, its first page and the one task, downloading. A link that expired or was revoked says so in one
 * sentence, without a download.
 */
export function PublicDocumentShare(props: { org: PublicOrg; document?: SharedDocument }): JSX.Element {
  const locale = useLocale();
  const t = () => resolvePublicMessages(locale()).t;
  return (
    <Show
      when={props.document}
      fallback={<PublicGone org={props.org} icon="link-off" title={t().documentGoneTitle} text={t().documentGoneText} />}
    >
      {(file) => {
        const sign = () => signOf(file().kind);
        const download = () => (
          <Button variant="primary" icon="download" href={file().downloadHref} download>
            {t().download}
          </Button>
        );
        return (
          <Workspace head={<PublicTop org={props.org} note={t().sharedThroughCloud} />}>
            <Pane label={file().filename}>
              <Canvas label={file().filename}>
                <div class="gp-pub">
                  <article class="gp-pub-col">
                    <header class="gp-pub-head">
                      <span class="gp-pub-mark" style={{ "--gp-c": sign().color }} aria-hidden="true">
                        <i class={`ti ti-${sign().icon}`} />
                      </span>
                      <div>
                        <h1>{file().filename}</h1>
                        <Show when={file().sentence}>
                          <p>{file().sentence}</p>
                        </Show>
                      </div>
                      <div class="gp-pub-acts">{download()}</div>
                    </header>
                    {/* three facts in words; the phone keeps what it needs to decide: the size and how long it lasts */}
                    <dl class="gp-pub-facts">
                      <div>
                        <dt>{t().sizeLabel}</dt>
                        <dd>{file().size}</dd>
                      </div>
                      <div data-wide-only>
                        <dt>{t().issuedLabel}</dt>
                        <dd>{file().issued}</dd>
                      </div>
                      <div>
                        <dt>{t().validUntilLabel}</dt>
                        <dd>
                          {file().validUntil}
                          {/* the time left: on its last day in amber and on every width, before that from 768 px */}
                          <span data-ends-today={file().endsToday ? "" : undefined} data-wide-only={file().endsToday ? undefined : ""}>
                            {` · ${file().left}`}
                          </span>
                        </dd>
                      </div>
                    </dl>
                    {/* a neutral first page, never an embedded PDF viewer; only a PDF has pages (the read has no
                        page count, so neither "2 Seiten" nor "Seite 1 von 2") */}
                    <Show when={file().kind === "PDF"}>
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
                    {/* the phone: the one action under the preview, across the column */}
                    <div class="gp-pub-down">{download()}</div>
                  </article>
                </div>
              </Canvas>
            </Pane>
          </Workspace>
        );
      }}
    </Show>
  );
}
