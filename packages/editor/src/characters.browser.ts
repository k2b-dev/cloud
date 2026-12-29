/** The browser knows every name itself, so the 2,000 names of `characters.ts` stay out of its code. */
export const charactersOf = (reference: string): string => {
  const element = document.createElement("span");
  element.innerHTML = reference;
  return element.textContent ?? reference;
};
