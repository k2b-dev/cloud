import type { Action, WidthPersistence } from "@k2b/ui/v2";
import { Canvas, navRail, Pane, readWidthCookie, Workspace } from "@k2b/ui/v2";
import { createContext, type JSX, onMount, Show, untrack, useContext } from "solid-js";
import { useStartMessages } from "../start/start-messages";
import { FolderHead, type FolderHeadProps } from "./FolderHead.port";
import { createAction, FilesNav, type FilesNavProps } from "./files-nav";

/** The room a file's details keep beside the list, open or closed, so the sidebar never moves when they open. */
const DETAIL = { min: 340, default: 418 };
const DETAIL_MAX = 640;
/** Where the width a person gave the details is kept; the server reads it back, so a page opens at it. */
export const FRAME_WIDTHS = "filesv2";
type Widths = WidthPersistence["widths"];
const WidthsContext = createContext<() => Widths>(() => undefined);

/** The frame of the pages the workspace draws in place: the one sidebar of Files and the columns beside it. */
export function FilesFrame(props: {
  nav: FilesNavProps;
  /** The kept width of the details, as the server read it (`readWidthCookie`). */
  widths?: Widths;
  children: JSX.Element;
}) {
  const t = useStartMessages();
  // The details come and go with what is chosen: each time they open at the width the person gave them last.
  let live = false;
  onMount(() => {
    live = true;
  });
  const widths = () => (live ? readWidthCookie(document.cookie, FRAME_WIDTHS) : props.widths);
  // a folder brings its own "Neu"; on every other page the phone's floating button leads to the own storage
  const inFolder = () => typeof props.nav.current === "object" && props.nav.current !== null;
  return (
    <WidthsContext.Provider value={widths}>
      <Workspace
        sidebar={<FilesNav {...props.nav} />}
        collapsible={navRail}
        primary={inFolder() ? undefined : createAction(props.nav.bases, t().create, props.nav.onNavigate)}
        detail={DETAIL.min}
        detailEmpty={{ widen: true }}
      >
        {props.children}
      </Workspace>
    </WidthsContext.Provider>
  );
}

/**
 * The columns of a page: what it shows, and beside it what is open. Both draw their own head, so the list's path and
 * commands and the details' name stay one piece with what stands under them.
 */
export function FilesColumns(props: {
  label: string;
  /** The head of a folder: its path and what the page does. */
  head?: FolderHeadProps;
  children: JSX.Element;
  /** What is open beside the list; on the phone it is the page, with the way back to the list. */
  detail?: { label: string; back: Action; create: () => { tools: () => JSX.Element; content: () => JSX.Element } } | null;
}) {
  const widths = useContext(WidthsContext);
  return (
    <Pane.Split persist={{ key: FRAME_WIDTHS, widths: widths(), max: DETAIL_MAX }}>
      <Pane label={props.label}>
        <Canvas label={props.label} height="fill">
          <div class="filesv2-column">
            <Show when={props.head}>{(head) => <FolderHead {...head()} />}</Show>
            {props.children}
          </div>
        </Canvas>
      </Pane>
      <Show when={props.detail}>
        {(detail) => {
          // drawn once while something is open: a new way back or name must not mount the details again
          const { tools, content } = untrack(() => detail().create)();
          return (
            <Pane detail ownHead label={detail().label} width={DETAIL} persistIndex={0} back={detail().back} backActions={tools()}>
              <Canvas label={detail().label} height="fill">
                {content()}
              </Canvas>
            </Pane>
          );
        }}
      </Show>
    </Pane.Split>
  );
}
