import type { Action } from "@k2b/ui/v2";
import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { FilesNav, type FilesNavProps } from "./files-nav";

/** The room a file's details keep beside the list, open or closed, so the sidebar never moves when they open. */
const DETAIL = { min: 340, default: 418 };

/** The frame of the pages the workspace draws in place: the one sidebar of Files and the columns beside it. */
export function FilesFrame(props: { nav: FilesNavProps; children: JSX.Element }) {
  return (
    <Workspace sidebar={<FilesNav {...props.nav} />} detail={DETAIL.min} detailEmpty={{ widen: true }}>
      {props.children}
    </Workspace>
  );
}

/**
 * The columns of a page: what it shows, and beside it what is open. Both draw their own head, so the list's path and
 * commands and the details' name stay one piece with what stands under them.
 */
export function FilesColumns(props: {
  label: string;
  children: JSX.Element;
  /** What is open beside the list; on the phone it is the page, with the way back to the list. */
  detail?: { label: string; back: Action; content: () => JSX.Element } | null;
}) {
  return (
    <Pane.Split>
      <Pane label={props.label}>
        <Canvas label={props.label} height="fill">
          {props.children}
        </Canvas>
      </Pane>
      <Show when={props.detail}>
        {(detail) => (
          <Pane detail ownHead label={detail().label} width={DETAIL} back={detail().back}>
            <Canvas label={detail().label} height="fill">
              {detail().content()}
            </Canvas>
          </Pane>
        )}
      </Show>
    </Pane.Split>
  );
}
