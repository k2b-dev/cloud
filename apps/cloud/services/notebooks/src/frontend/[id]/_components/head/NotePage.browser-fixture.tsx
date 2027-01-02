import type { NoteWorkspaceProps } from "../NoteWorkspace";
import NoteWorkspace from "../NoteWorkspace.island";

/** The note's workspace as `page.tsx` places it: an island of the server's page. */
export default function NotePage(props: NoteWorkspaceProps) {
  return (
    <NoteWorkspace
      ctx={props.ctx}
      mode={props.mode}
      canEdit={props.canEdit}
      note={props.note}
      emptyText={props.emptyText}
      history={props.history}
    />
  );
}
