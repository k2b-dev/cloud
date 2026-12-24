/** Brings a field into the middle of the dialog's own scroll area; the dialog itself never moves. */
const reveal = (field: HTMLElement) => {
  let area = field.parentElement;
  while (area && getComputedStyle(area).overflowY !== "auto") area = area.parentElement;
  if (area) area.scrollTop += field.getBoundingClientRect().top - area.getBoundingClientRect().top - area.clientHeight / 2;
};

/** Takes the focus to the field that keeps the item from being saved. */
export const focusProblem = (form: HTMLElement | undefined) => {
  const field = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!field) return;
  reveal(field);
  field.focus({ preventScroll: true });
};

/** The main action of the dialog, the last button of its foot, keeps the focus while the form rests. */
export const focusMainAction = (form: HTMLElement | undefined) =>
  [...(form?.closest('[role="dialog"]')?.querySelectorAll("button") ?? [])].at(-1)?.focus({ focusVisible: false } as FocusOptions);

/** The title, with the caret behind what is already written. */
export const focusTitle = (title: HTMLInputElement | HTMLTextAreaElement | undefined) => {
  title?.focus({ preventScroll: true });
  title?.setSelectionRange(title.value.length, title.value.length);
};
