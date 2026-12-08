import type { ComponentProps } from "solid-js";
import PublicForm from "../../../_components/forms/PublicForm.island";
import type { PublicOrg } from "../../public-org";

/**
 * Besucherseiten-Verlauf v2: the task directly on the reception wash. MinimalLayout owns the plate and column.
 */
export function PublicFormScreen(props: Omit<ComponentProps<typeof PublicForm>, "recipient"> & { org: PublicOrg }) {
  return (
    <div class="gp-pub">
      <PublicForm
        publicToken={props.publicToken}
        form={props.form}
        fields={props.fields}
        inlineTargetFields={props.inlineTargetFields}
        relationLabels={props.relationLabels}
        visitor={props.visitor}
        signature={props.signature}
        dateConfig={props.dateConfig}
        recipient={props.org.name}
      />
    </div>
  );
}

/** A form link that no longer opens a form: who shared it, what happened and what the person can do, no form. */
export function PublicFormUnavailable(props: { org: PublicOrg; title: string; text: string }) {
  return (
    <section class="gp-pub gp-pub-message">
      <span class="gp-pub-big" aria-hidden="true">
        <i class="ti ti-link-off" />
      </span>
      <h1>{props.title}</h1>
      <p>{props.text}</p>
    </section>
  );
}
