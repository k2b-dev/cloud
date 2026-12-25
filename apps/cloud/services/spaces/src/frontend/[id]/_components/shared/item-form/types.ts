import type { DateContext } from "@k2b/stdlib";
import type {
  Recurrence,
  Space,
  SpaceColumn,
  SpaceItem,
  SpaceItemResourceReferenceInput,
  SpaceItemTemplate,
  SpaceTag,
  UpdateItem,
} from "@/contracts";

export type Priority = "low" | "medium" | "high" | "urgent";
export type ItemType = "task" | "event";

export type ItemFormData = {
  references?: SpaceItemResourceReferenceInput[];
  columnId: string;
  title: string;
  requestKey?: string;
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

/** The Space an item belongs to, as the dialog shows it: the name under the title and the colour of its sign. */
export type SpaceSign = Pick<Space, "id" | "name" | "color">;

/** The fields that can keep an item from being saved, each with its sentence. */
export type FieldErrors = Partial<Record<"title" | "start" | "end" | "until" | "count" | "link" | "status", string>>;

/** The days a template proposes for the new item, as quick values under the date, and the rule they come from. */
export type DateProposals = { options: { value: string; label: string }[]; hint: string; onPick: (day: string) => void };

export type ItemFormProps = {
  space: SpaceSign;
  item?: SpaceItem;
  /** `item` is one event of a series, changed on its own: it repeats nothing itself. */
  single?: boolean;
  quickCreate?: boolean;
  /** `templateId` opens a new item with that template chosen. */
  defaults?: Partial<ItemFormData> & { type?: ItemType; templateId?: string };
  columns: SpaceColumn[];
  tags?: SpaceTag[];
  /** Create only: templates of the Space; the dialog offers those of the chosen kind. */
  templates?: SpaceItemTemplate[];
  /** Confirm a change before the save starts; returning false keeps the draft. */
  beforeSubmit?: (data: ItemFormData) => Promise<boolean>;
  /**
   * `data` is the whole item as the form shows it, `changes` what the person changed in an existing one, empty for
   * nothing. May return a promise: the form then stays busy until it settles and shows a rejection as its error.
   */
  onSubmit: (data: ItemFormData, signal: AbortSignal | undefined, changes: UpdateItem) => void | Promise<void>;
  onCancel: () => void;
  dateConfig?: DateContext;
};
