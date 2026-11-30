import { codeFrameWrapper } from "@k2b/cloud/code";
import PageProvenance from "./PageProvenance.island";
import type { CodePageProvenanceSeed } from "./page-provenance-contracts";

/**
 * A Code page as Core hosts it in every layout: the page's HTML in a sandboxed frame, and a footer with the feat/code
 * label after it. Core draws the label outside the frame: the page runs in an opaque origin, so it can neither reach,
 * restyle nor cover the label. The footer belongs to the page's own scroll area, so the frame always ends above it.
 */
export default function CodePageHost(props: {
  /** The frame's whole document (`codeFrameDocument`), with Cloud's policy in front of the page. */
  document: string;
  title: string;
  codeId: string;
  locale: string;
  provenance: CodePageProvenanceSeed;
}) {
  return (
    // The host is the print region, so a printed or saved page keeps its label after the page.
    <div class="code-page-host" data-code-page-host="" data-print-region="">
      {/* The wrapper of the Cloud origin, without scripts, holds the sandboxed frame; its policy keeps the frame on
          its own document. */}
      <iframe
        class="code-page-host__frame"
        data-code-page-frame=""
        title={props.title}
        srcdoc={codeFrameWrapper(props.document, props.title)}
      />
      <div class="code-page-provenance" data-code-provenance="">
        <PageProvenance provenance={props.provenance} codeId={props.codeId} locale={props.locale} />
      </div>
    </div>
  );
}
