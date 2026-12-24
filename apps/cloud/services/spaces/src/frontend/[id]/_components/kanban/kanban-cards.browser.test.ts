import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import { defineKanbanPart } from "./kanban-board.browser-run";

await defineKanbanPart(
  import.meta.path,
  "cards",
  "Kanban cards show their title, due day and workers, no reactions, also beside Detail",
  browserName,
  process.env,
);
