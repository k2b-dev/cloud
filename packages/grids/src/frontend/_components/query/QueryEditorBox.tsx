import { useLocale } from "@k2b/ui";
import { For, type JSX } from "solid-js";
import type { DslQueryPreviewDiagnostic } from "../../../contracts";
import { queryMessages } from "./messages";

/** What a run found, at its line: "Zeile 3: …"; a finding without a line names the query. */
export function QueryFindings(props: { diagnostics: readonly DslQueryPreviewDiagnostic[] }) {
  const locale = useLocale();
  const t = () => queryMessages.resolve([locale()]).t;
  return (
    <For each={props.diagnostics}>
      {(diagnostic) => (
        <p class="gq-qerr" role="alert">
          <i class="ti ti-alert-circle" aria-hidden="true" />
          <span>
            <b>{diagnostic.line ? t().lineAt({ line: diagnostic.line }) : `${t().query}:`}</b> {diagnostic.message}
          </span>
        </p>
      )}
    </For>
  );
}

/**
 * The editor's box (mockup `cloud-dev/w4-grids-rest` v3, `p-query`, "Bearbeiten"; styles in `styles/query.port.css`):
 * the editor with its line numbers, what the run found at its line, and how to run it with the help beside the
 * sources. A drawing: the screen places it inside a `Canvas` (over the result, or in the phone's sheet) and hands it
 * the editor and the sources menu.
 */
export default function QueryEditorBox(props: {
  editor: JSX.Element;
  /** The menu of sources and their fields (the screen's v2 `Menu`). */
  sources: JSX.Element;
  diagnostics: readonly DslQueryPreviewDiagnostic[];
  helpHref: string;
}) {
  const locale = useLocale();
  const t = () => queryMessages.resolve([locale()]).t;
  return (
    <div class="gq-qed">
      {props.editor}
      <QueryFindings diagnostics={props.diagnostics} />
      <div class="gq-qhint">
        <span>
          <kbd>⌘</kbd>
          <kbd>↵</kbd> {t().runsWith} · <a href={props.helpHref}>{t().writingHelp}</a>
        </span>
        {props.sources}
      </div>
    </div>
  );
}
