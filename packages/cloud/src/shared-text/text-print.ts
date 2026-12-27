/** Tells two states of a text apart without keeping either: its length and a 64-bit checksum. It protects nothing. */
export const textPrint = (text: string): string => {
  let a = 0xdeadbeef,
    b = 0x41c6ce57;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
};
