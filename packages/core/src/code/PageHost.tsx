import { CODE_FRAME_SANDBOX } from "@k2b/cloud/code";
import CodePageFrame from "./PageFrame.island";
import PageProvenance from "./PageProvenance.island";
import type { CodePageProvenanceSeed } from "./page-provenance-contracts";

/**
 * A Code page as Core hosts it in every layout: the page's HTML in a sandboxed frame with its bridge, and a footer with the feat/code
 * label after it. Core draws the label outside the frame: the page runs in an opaque origin, so it can neither reach,
 * restyle nor cover the label. The footer belongs to the page's own scroll area, so the frame always ends above it.
 */
export default function CodePageHost(props: {
  /** The frame's whole document (`codeFrameDocument`), with Cloud's policy in front of the page. */
  document: string;
  title: string;
  codeId: string;
  /** The session-bound token the bridge sends with the page's requests; null on public pages. */
  csrf: string | null;
  /** Whether the page may ask for input (`codePageTakesInput`). */
  takesInput: boolean;
  locale: string;
  provenance: CodePageProvenanceSeed;
}) {
  return (
    // The host is the print region, so a printed or saved page keeps its label after the page.
    <div class="code-page-host" data-code-page-host="" data-print-region="">
      <iframe
        class="code-page-host__frame"
        data-code-page-frame=""
        title={props.title}
        sandbox={CODE_FRAME_SANDBOX}
        referrerpolicy="no-referrer"
        srcdoc={props.document}
      />
      <CodePageFrame codeId={props.codeId} csrf={props.csrf} locale={props.locale} title={props.title} />
      <div class="code-page-provenance" data-code-provenance="">
        <PageProvenance provenance={props.provenance} codeId={props.codeId} form={props.takesInput} locale={props.locale} />
      </div>
    </div>
  );
}
