import SpaceScreen, { type SpaceScreenProps } from "./SpaceScreen";
import { type PackedWorkspaceState, restoreWorkspaceState } from "./workspace-transport";

/**
 * The Space page's island. Its state arrives packed, as the first HTML carries it; it renders the restored state, on
 * the server as in the browser.
 */
export default function SpaceScreenIsland(props: Omit<SpaceScreenProps, "state"> & { state: PackedWorkspaceState }) {
  return <SpaceScreen {...props} state={restoreWorkspaceState(props.state)} />;
}
