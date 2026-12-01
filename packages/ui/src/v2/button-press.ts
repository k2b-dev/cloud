/**
 * Which bound Button started a mutation's current call, internal to Button. Several Buttons may share one mutation, such
 * as the delete of every row: only the pressed one turns busy and reports its failure, with its own `action` as retry.
 * `since` is the mutation's `settledAt()` at the press, so the press belongs to the next settle only.
 */
export type ButtonPress = { button: symbol; since: number | null };

export const buttonPresses = new WeakMap<object, ButtonPress>();
