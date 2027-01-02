import { useLocale } from "@k2b/ui";
import { Field, Select } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import type { AiModelRequest } from "../shared/ai-models";
import type { AiModelChooserState } from "./model-choice";
import { aiModelFieldItems, aiModelFieldRequest, aiModelFieldValue } from "./model-chooser";
import { aiModelChooserMessages } from "./model-chooser-messages";

/**
 * `AiModelField` for a v2 page: the same choices (no default, the assigned classes, the models outside them) in v2's
 * `Field` and `Select`, as wide as the other fields. The chosen class's subtitle, or the reason the chosen model is
 * unavailable, stands as the field's hint; without one the hint is `description`. Models that could not be loaded
 * show the field's error with "Try again" in its label line.
 */
export function AiModelFieldV2(props: {
  label: string;
  description?: string;
  noneLabel: string;
  state: AiModelChooserState;
  value: AiModelRequest | null;
  onChange: (request: AiModelRequest | null) => void;
  onRetry?: () => void;
  disabled?: boolean;
}): JSX.Element {
  const locale = useLocale();
  const t = () => aiModelChooserMessages.resolve([locale()]).t;
  const items = () => (props.state.status === "ready" ? aiModelFieldItems(locale(), props.state.models, props.value, props.noneLabel) : []);
  const chosen = () => items().find((item) => item.value === aiModelFieldValue(props.value));
  const failed = () => props.state.status === "error";
  return (
    <Field
      label={props.label}
      hint={chosen()?.description ?? props.description}
      error={failed() ? t().loadFailed : undefined}
      action={failed() && props.onRetry ? { label: t().retry, onClick: props.onRetry } : undefined}
    >
      <Select
        options={items().map((item) => ({ value: item.value, label: item.label }))}
        value={aiModelFieldValue(props.value)}
        placeholder={props.state.status === "loading" ? t().loading : failed() ? t().chipNotLoaded : undefined}
        disabled={props.disabled || props.state.status !== "ready"}
        onChange={(next) => props.onChange(aiModelFieldRequest(next))}
      />
    </Field>
  );
}
