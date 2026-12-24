import { useLocale } from "@k2b/ui";
import { Check, Field, type LookupLoad, Select } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { Show } from "solid-js";
import type { SpaceColumn, SpaceTag } from "@/contracts";
import { useSpaceMessages } from "../../../messages";
import { Pair, Topic } from "./ItemFormParts.port";
import { useItemFormMessages } from "./messages";
import { formPriorities, statusChoices, tagChoices } from "./options";
import type { FieldErrors } from "./types";

/** Where an item belongs: its status and priority, its tags and the people who take care of it. */
export const OrganizeFields = (props: {
  columns: readonly SpaceColumn[];
  columnId: string;
  onColumn: (id: string) => void;
  priority: string;
  onPriority: (priority: string) => void;
  tags: readonly SpaceTag[];
  tagIds: readonly string[];
  onTags: (ids: string[]) => void;
  people: readonly LookupItem[];
  loadPeople: LookupLoad;
  onPeople: (ids: string[]) => void;
  errors: FieldErrors;
  /** Only where a template may assign whoever creates the item. */
  assignMe?: { on: boolean; onChange: (on: boolean) => void };
}) => {
  const spaces = useSpaceMessages();
  const t = useItemFormMessages();
  const locale = useLocale();
  return (
    <Topic
      title={t.organize}
      end={
        <Show when={props.assignMe}>
          {(assign) => <Check switch label={spaces.assignMe} checked={assign().on} onChange={assign().onChange} />}
        </Show>
      }
    >
      <Pair>
        <Field label={spaces.status} name="status" error={props.errors.status}>
          <Select value={props.columnId} placeholder={spaces.status} options={statusChoices(props.columns)} onChange={props.onColumn} />
        </Field>
        <Field label={spaces.priority} name="priority">
          <Select value={props.priority} options={formPriorities(locale())} onChange={props.onPriority} />
        </Field>
      </Pair>
      <Pair>
        <Show when={props.tags.length > 0}>
          <Field label={spaces.tags} name="tags">
            <Select
              multiple
              search
              openOnFocus
              placeholder={spaces.findTag}
              noResults={spaces.noTagFound}
              value={props.tagIds}
              options={tagChoices(props.tags)}
              onChange={props.onTags}
            />
          </Field>
        </Show>
        <Field label={t.assignees} name="assignees">
          <Select
            multiple
            openOnFocus
            placeholder={spaces.findPerson}
            noResults={spaces.nobodyFound}
            value={props.people.map((person) => person.value)}
            known={props.people}
            load={props.loadPeople}
            onChange={props.onPeople}
          />
        </Field>
      </Pair>
    </Topic>
  );
};
