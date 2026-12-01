import { codeFrameWrapper } from "@k2b/cloud/code";
import CodePageFrame from "./PageFrame.island";
import PageProvenance from "./PageProvenance.island";
import type { CodePageProvenanceSeed } from "./page-provenance-contracts";

/**
 * A Code page as Core hosts it in every layout: the page's HTML in a sandboxed frame with its bridge, and a footer with
 * the feat/code label after it; in the visitor frame the label is the card's head row before it. Core draws the label
 * outside the frame: the page runs in an opaque origin, so it can neither reach, restyle nor cover the label. The footer
 * belongs to the page's own scroll area, so the frame always ends above it.
 */
export default function CodePageHost(props: {
  /** The frame's whole document (`codeFrameDocument`), with Cloud's policy in front of the page. */
  document: string;
  title: string;
  /** The page runs its own scripts; the label outside the frame says so. */
  scripts: boolean;
  codeId: string;
  /** The session-bound token the bridge sends with the page's requests; null on public pages. */
  csrf: string | null;
  locale: string;
  provenance: CodePageProvenanceSeed;
  /**
   * `reception`: a public page in the visitor pages' Empfang frame. It stands as a card whose top row is the label, so a
   * visitor reads "no passwords" before the page, also with a screen reader or the keyboard.
   */
  frame?: "workspace" | "reception" | "plain";
}) {
  const head = props.frame === "reception";
  const label = (
    <div class="code-page-provenance" data-code-provenance="">
      <PageProvenance provenance={props.provenance} codeId={props.codeId} locale={props.locale} scripts={props.scripts} />
    </div>
  );
  return (
    // The host is the print region, so a printed or saved page keeps its label after the page.
    <div
      class="code-page-host"
      data-code-page-host=""
      data-print-region=""
      data-frame={props.frame}
      data-scripts={props.scripts ? "" : undefined}
    >
      {head ? label : null}
      {/* The wrapper of the Cloud origin, without scripts, holds the sandboxed frame; its policy keeps the frame on
          its own document. */}
      <iframe
        class="code-page-host__frame"
        data-code-page-frame=""
        title={props.title}
        srcdoc={codeFrameWrapper(props.document, props.title)}
      />
      <CodePageFrame codeId={props.codeId} csrf={props.csrf} locale={props.locale} title={props.title} owner={props.provenance.label} />
      {head ? null : label}
    </div>
  );
}
