/** Letters compared as people type them: without case and accents. */
const plain = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether a typed text finds an option: each of its words stands in the option's label or in its quiet words. */
export const optionMatches = (option: { label: string; meta?: string; description?: string }, text: string): boolean => {
  const needles = plain(text).split(/\s+/).filter(Boolean);
  if (needles.length === 0) return true;
  const hay = plain(`${option.label} ${option.meta ?? ""} ${option.description ?? ""}`);
  return needles.every((needle) => hay.includes(needle));
};
