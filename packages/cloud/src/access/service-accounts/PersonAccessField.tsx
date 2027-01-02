import { Choice, Field, Picture, Row } from "@k2b/ui/v2";
import { type ComponentProps, Show } from "solid-js";
import type { AccountHome } from "./account-home";
import type { PersonAccountWords } from "./person-messages";

const APPS = [
  { icon: "mail", color: "var(--k2-data-cyan)" },
  { icon: "note", color: "var(--k2-data-amber)" },
  { icon: "layout-kanban", color: "var(--k2-data-emerald)" },
  { icon: "folders", color: "var(--k2-data-blue)" },
] as const;
/** Four applications, and the robot at each one that the account opens. */
const AccessPicture = (props: { opens: (icon: string) => boolean }) => (
  <Picture.Row>
    {APPS.map(({ icon, color }) => (
      <Picture.Sign
        icon={icon}
        color={props.opens(icon) ? color : undefined}
        corner={props.opens(icon) ? <Picture.Seal icon="robot" /> : undefined}
      />
    ))}
  </Picture.Row>
);

/** What a new account of a person may do, and for one that exists, what was decided. */
export const PersonAccessField = (field: ComponentProps<AccountHome["AccessField"]> & { t: PersonAccountWords }) => (
  <Show
    when={field.account}
    fallback={
      <Field label={field.t.access}>
        <Choice
          cards
          name="service-account-access"
          label={field.t.access}
          value={field.value ?? undefined}
          disabled={field.disabled}
          onChange={field.onChange}
          options={[
            {
              value: "own",
              label: field.t.onlyWhereIAdd,
              meta: field.t.onlyWhereIAddMeta,
              picture: <AccessPicture opens={(icon) => icon === "note"} />,
            },
            {
              value: "owner",
              label: field.t.allThatIMay,
              meta: field.t.allThatIMayMeta,
              picture: <AccessPicture opens={() => true} />,
            },
          ]}
        />
      </Field>
    }
  >
    {(known) => (
      <Row
        icon={known().access === "owner" ? "user-shield" : "user-plus"}
        lines={[known().access === "owner" ? field.t.allThatYouMay : field.t.onlyWhereYouAdd, field.t.accessStays]}
      />
    )}
  </Show>
);
