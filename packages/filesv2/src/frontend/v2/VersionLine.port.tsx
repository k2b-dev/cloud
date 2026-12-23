import { createUniqueId, type JSX, Show } from "solid-js";

/**
 * PORT of `werkstatt-dezember` v6, `versionen`: one version on one line of the history, its number first and its time at
 * the end; it opens in place. Styled by `styles/folder.port.css` under `.vl`. The dot and the line under it stand where
 * the entries of a `Digest timeline` have theirs, because both share one list. @k2b/ui parts come in as `children`.
 */
export default function VersionLine(props: {
  label: string;
  /** The word behind the number of the file as it is now. */
  current?: string;
  at: string;
  time: string;
  open: boolean;
  onToggle: () => void;
  toggleRef?: (button: HTMLButtonElement) => void;
  /** A failed action, said also while the version is closed. */
  error?: JSX.Element;
  children: JSX.Element;
}) {
  const detail = createUniqueId();
  return (
    <div class="vl" role="listitem" data-port data-current={props.current ? "" : undefined}>
      <button
        type="button"
        class="vl-line"
        ref={(button) => props.toggleRef?.(button)}
        aria-current={props.current ? "true" : undefined}
        aria-expanded={props.open}
        aria-controls={props.open ? detail : undefined}
        onClick={() => props.onToggle()}
      >
        <b>{props.label}</b>
        <Show when={props.current}>{(word) => <span class="vl-now">{word()}</span>}</Show>
        <time dateTime={props.at}>{props.time}</time>
        <i class="ti ti-chevron-down" aria-hidden="true" />
      </button>
      {props.error}
      <Show when={props.open}>
        <div id={detail} class="vl-detail">
          {props.children}
        </div>
      </Show>
    </div>
  );
}
