export const SEARCH_CHUNK_CHARACTERS = 64 * 1024;
export const SEARCH_CHUNK_OVERLAP_CHARACTERS = 512;

const splitsSurrogatePair = (text: string, position: number): boolean =>
  text.charCodeAt(position - 1) >= 0xd800 &&
  text.charCodeAt(position - 1) <= 0xdbff &&
  text.charCodeAt(position) >= 0xdc00 &&
  text.charCodeAt(position) <= 0xdfff;

export const splitSearchText = (text: string): string[] => {
  if (!text) return [];
  const chunks: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + SEARCH_CHUNK_CHARACTERS, text.length);
    if (splitsSurrogatePair(text, end)) end -= 1;
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
    start = end - SEARCH_CHUNK_OVERLAP_CHARACTERS;
    if (splitsSurrogatePair(text, start)) start -= 1;
  }
  return chunks;
};
