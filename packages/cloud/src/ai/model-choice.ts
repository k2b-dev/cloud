import {
  AI_MODEL_CLASSES,
  type AiModelClass,
  type AiModelRequest,
  type AiModelUnavailableReason,
  type AiPeopleModels,
  aiModelClassFallbackChain,
} from "../shared/ai-models";

// What a chosen model means, without the controls to choose one: the phone app asks only this (#7431).

type Option = AiPeopleModels["options"][number];
export type AiModelChooserState = { status: "ready"; models: AiPeopleModels } | { status: "loading" } | { status: "error" };

/**
 * What a request shows: the class that answers, the option behind it, the class it fell back from, and why it cannot
 * answer. A model the person may no longer use is not among the options; only its class carries the reason.
 */
export const resolveAiModelChoice = (
  models: AiPeopleModels,
  request: AiModelRequest | null,
): {
  option: Option | undefined;
  class: AiModelClass | null;
  requested: AiModelClass | null;
  fellBack: boolean;
  unavailable?: AiModelUnavailableReason;
} => {
  const chosen = request ?? models.effectiveDefault;
  if ("id" in chosen) {
    const option = models.options.find((entry) => entry.id === chosen.id);
    const modelClass = AI_MODEL_CLASSES.find(
      (entry) => option?.classes.includes(entry) && models.classes.some((stop) => stop.class === entry),
    );
    return { option, class: modelClass ?? null, requested: modelClass ?? null, fellBack: false, unavailable: option?.unavailable };
  }
  for (const modelClass of [chosen.class, ...aiModelClassFallbackChain(chosen.class)]) {
    const stop = models.classes.find((entry) => entry.class === modelClass);
    if (stop) {
      const option = models.options.find((entry) => entry.id === stop.variantId);
      return {
        option,
        class: modelClass,
        requested: chosen.class,
        fellBack: modelClass !== chosen.class,
        unavailable: stop.unavailable ?? option?.unavailable,
      };
    }
  }
  return { option: undefined, class: null, requested: chosen.class, fellBack: false };
};

/** Whether the chosen model holds a draft back: no model at all, a used-up budget, or a model no longer allowed. */
export const aiModelBlocksSending = (state: AiModelChooserState, value: AiModelRequest | null): boolean => {
  if (state.status !== "ready") return false;
  if (state.models.options.length === 0) return true;
  const reason = resolveAiModelChoice(state.models, value).unavailable;
  return reason?.code === "budget_exhausted" || reason?.code === "access_revoked";
};
