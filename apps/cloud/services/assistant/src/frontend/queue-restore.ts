import type { aiComposerDraft } from "@k2b/cloud/ai/ui";

type ComposerDraft = ReturnType<typeof aiComposerDraft>;
type WrittenDraft = { readonly [Part in keyof ComposerDraft]: Readonly<ComposerDraft[Part]> };

/**
 * A message that comes back from the queue into the field. `current` is what the person wrote there meanwhile: it stays
 * in front, and the inline references of the returning text move behind it.
 */
export const restoreIntoDraft = (current: WrittenDraft | null, restored: ComposerDraft): ComposerDraft => {
  if (!current) return restored;
  const prefix = current.text && restored.text ? `${current.text}\n\n` : current.text;
  return {
    text: prefix + restored.text,
    attachments: [...current.attachments, ...restored.attachments],
    mentions: [
      ...current.mentions,
      ...restored.mentions.map((mention) => ({ ...mention, start: mention.start + prefix.length, end: mention.end + prefix.length })),
    ],
    quotes: [...current.quotes, ...restored.quotes],
  };
};
