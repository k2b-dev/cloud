import type { Block, ViewForm } from "./schema";

/** Fixed parameters are not fields the person can inspect or change. */
export function formHasFixedInput(form: ViewForm): boolean {
  return Object.keys(form.input ?? {}).length > 0;
}

/** The host has already checked that there is at most one. A Code page Form has no continuation. */
export function viewForm(blocks: readonly Block[]): ViewForm | undefined {
  for (const block of blocks) {
    if (block.kind === "Form" && "then" in block) return block;
    if (block.kind === "Section") {
      const nested = viewForm(block.children);
      if (nested) return nested;
    }
  }
}
