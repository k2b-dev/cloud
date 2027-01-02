/** A whole number from 0 to `max` as somebody types it, also with its unit; nothing for other text. */
export const wholeNumber = (text: string, max: number) => {
  const number = Number(/^(\d{1,3})\s*[%°]?$/.exec(text)?.[1] ?? Number.NaN);
  return number <= max ? number : undefined;
};
