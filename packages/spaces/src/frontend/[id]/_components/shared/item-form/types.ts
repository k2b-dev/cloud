import type { DateContext } from "@k2b/stdlib";
import type {
  EstimateSuggestionResult,
  Recurrence,
  SpaceColumn,
  SpaceItem,
  SpaceItemResourceReferenceInput,
  SpaceItemTemplate,
  SpaceTag,
} from "@/contracts";

export type Priority = "low" | "medium" | "high" | "urgent";
export type ItemType = "task" | "event";

export type ItemFormData = {
  references?: SpaceItemResourceReferenceInput[];
  columnId: string;
  title: string;
  expectedTitle?: string;
  requestKey?: string;
  addAssigneeIds?: string[];
  removeAssigneeIds?: string[];
  description?: string;
  location?: string | null;
  url?: string | null;
  startsAt?: string;
  endsAt?: string;
  allDay?: boolean;
  recurrence?: Recurrence | null;
  deadline?: string;
  estimatedDurationMinutes?: number | null;
  priority?: Priority | null;
  assigneeIds?: string[];
  tagIds?: string[];
  /** Create only: checklist entries the new task starts with. */
  checklist?: string[];
  /** Create only: also assign the person who creates the item. */
  assignCreator?: boolean;
};

export type ItemFormProps = {
  spaceId: string;
  item?: SpaceItem;
  quickCreate?: boolean;
  /** `templateId` opens a new item with that template chosen. */
  defaults?: Partial<ItemFormData> & { type?: ItemType; templateId?: string };
  columns: SpaceColumn[];
  tags?: SpaceTag[];
  /** Create only: templates of the Space; the dialog offers those of the chosen kind. */
  templates?: SpaceItemTemplate[];
  /** Confirm a change before the save starts; returning false keeps the draft. */
  beforeSubmit?: (data: ItemFormData) => Promise<boolean>;
  /** May return a promise: the form then stays busy until it settles and shows a rejection as its error. */
  onSubmit: (data: ItemFormData, signal?: AbortSignal) => void | Promise<void>;
  onCancel: () => void;
  submitLabel?: string;
  title?: string;
  icon?: string;
  dateConfig?: DateContext;
  /** Edit only: asks the assistant for the task's estimate once the form opens, and offers it in the estimate field. */
  loadEstimateSuggestion?: (signal: AbortSignal) => Promise<EstimateSuggestionResult>;
};
