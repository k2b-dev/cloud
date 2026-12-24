/** The colour of a tag's pill, one of four (`data-tone`), the same while the note is written and in Book. */
export const tagTone = (tag: string): number => Array.from(tag.toLowerCase()).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 4;
