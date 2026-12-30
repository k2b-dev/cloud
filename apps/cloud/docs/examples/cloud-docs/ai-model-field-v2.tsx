import type { AiModelRequest, AiPeopleModels } from "@k2b/cloud/ai";
import { AiModelField } from "@k2b/cloud/ai/v2";

// The default model of an application on a v2 page (see ai/chat-interface.md, "Set a model outside the composer").
export function DefaultModel(props: {
  models: AiPeopleModels | null;
  failed: boolean;
  retry: () => void;
  value: AiModelRequest | null;
  onChange: (next: AiModelRequest | null) => void;
}) {
  return (
    <AiModelField
      label="Default model"
      noneLabel="No default"
      state={props.models ? { status: "ready", models: props.models } : props.failed ? { status: "error" } : { status: "loading" }}
      onRetry={props.retry}
      value={props.value}
      onChange={props.onChange}
    />
  );
}
