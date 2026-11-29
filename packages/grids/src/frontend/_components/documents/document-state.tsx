import type { Status } from "@k2b/ui/v2";

/**
 * A document's state as the mockup draws it: a dot in its tone and its word (`styles/documents.port.css`, `.gd-state`).
 * Drawn markup for the documents screen's Canvases; it brings no v2 part.
 */
export default function DocumentState(props: { status?: Status; label: string; suffix?: string }) {
  return (
    <span class="gd-state" data-tone={props.status === "ok" || props.status === "warn" ? props.status : undefined}>
      <span class="gd-dot" aria-hidden="true" />
      {props.label}
      {props.suffix ? ` ${props.suffix}` : ""}
    </span>
  );
}
