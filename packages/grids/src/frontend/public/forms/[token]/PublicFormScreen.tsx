import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import type { ComponentProps } from "solid-js";
import PublicForm from "../../../_components/forms/PublicForm.island";
import { PublicGone } from "../../PublicGone";
import { type PublicOrg, PublicTop } from "../../PublicTop";

/**
 * A shared form for a visitor (mockup `p-pubform`, ported in `styles/public.port.css`): who asks at the top, then in a
 * reading column of 680 px the form's sign, title and sentence and its fields on v2 controls; after sending, a
 * thank-you in their place.
 */
export function PublicFormScreen(props: Omit<ComponentProps<typeof PublicForm>, "recipient"> & { org: PublicOrg }) {
  const title = () => props.form.config.title ?? props.form.name;
  return (
    <Workspace head={<PublicTop org={props.org} />}>
      <Pane label={title()}>
        <Canvas label={title()}>
          <div class="gp-pub">
            <div class="gp-pub-col">
              <PublicForm
                publicToken={props.publicToken}
                form={props.form}
                fields={props.fields}
                inlineTargetFields={props.inlineTargetFields}
                dateConfig={props.dateConfig}
                recipient={props.org.name}
              />
            </div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}

/** A form link that no longer opens a form: who shared it, what happened and what the person can do, no form. */
export function PublicFormUnavailable(props: { org: PublicOrg; title: string; text: string }) {
  return <PublicGone org={props.org} icon="link-off" title={props.title} text={props.text} />;
}
