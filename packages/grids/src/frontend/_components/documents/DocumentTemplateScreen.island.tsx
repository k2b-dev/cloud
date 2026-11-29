import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import DocumentsScreen from "./DocumentsScreen";
import { documentsScreenProps } from "./documents-screen-state";

/** A template's tab of the documents of a base on v2: the document template route of the base page, on the one screen. */
export default function DocumentTemplateScreenIsland(props: { state: PublicOkWorkspaceState; now: string }) {
  const route = props.state.route;
  if (route.kind !== "documentTemplate") return null;
  return (
    <DocumentsScreen
      {...documentsScreenProps(props.state, route, props.now)}
      scope={{
        kind: "template",
        table: route.table,
        template: route.template,
        editableTemplate: route.canManageTemplate ? route.editableTemplate : null,
        canWriteTemplate: route.canWriteTemplate,
        initialRecordId: route.initialRecordId,
        initialState: { q: route.initialSearch, path: route.initialPath, document: route.initialDocument?.id ?? null },
        months: route.months,
        numberPreview: route.numberPreview,
        updatedByName: route.updatedByName,
      }}
    />
  );
}
