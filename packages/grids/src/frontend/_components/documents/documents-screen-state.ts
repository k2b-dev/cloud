import { navigationState } from "../workspace/navigation-catalog";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import type { DocumentsScreenProps, DocumentsTemplateTab } from "./DocumentsScreen";

/**
 * What both document addresses give their one screen from the base page's state: the frame, the tabs (the templates
 * the sidebar shows, the open one always among them), the counts and the open document.
 */
export const documentsScreenProps = (
  state: PublicOkWorkspaceState,
  route: Extract<PublicOkWorkspaceState["route"], { kind: "documents" | "documentTemplate" }>,
  now: string,
): Omit<DocumentsScreenProps, "scope"> => {
  const templates: DocumentsTemplateTab[] = state.catalog.sidebarDocumentTemplates.map(({ template, table }) => ({
    id: template.id,
    tableId: table.id,
    name: template.name,
  }));
  if (route.kind === "documentTemplate" && !templates.some((tab) => tab.id === route.template.id))
    templates.push({ id: route.template.id, tableId: route.table.id, name: route.template.name });
  return {
    frame: navigationState(state),
    revision: state.workspaceRevision,
    baseId: state.base.id,
    templates,
    counts: route.documentCounts,
    documentTemplateLevels: state.catalog.documentTemplateLevels,
    linkableWorkflowIds: state.catalog.workflows.map((workflow) => workflow.id),
    initialBrowserPage: route.initialBrowserPage,
    initialDocument: route.initialDocument,
    dateConfig: state.dateConfig,
    now,
  };
};
