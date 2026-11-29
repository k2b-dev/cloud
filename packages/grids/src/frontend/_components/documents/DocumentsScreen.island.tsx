import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import DocumentsScreen from "./DocumentsScreen";
import { documentsScreenProps } from "./documents-screen-state";

/** "Alle" of the documents of a base on v2: the documents route of the base page, with the base's frame. */
export default function DocumentsScreenIsland(props: { state: PublicOkWorkspaceState; now: string }) {
  const route = props.state.route;
  if (route.kind !== "documents") return null;
  return (
    <DocumentsScreen
      {...documentsScreenProps(props.state, route, props.now)}
      scope={{ kind: "all", canWriteDocuments: route.canWriteDocuments, initialCatalog: route.initialCatalog, facets: route.facets }}
    />
  );
}
