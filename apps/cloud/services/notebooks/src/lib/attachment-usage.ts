/** The notes that use a file, in their text or as their cover. `count` includes those in the trash. */
export type AttachmentUsage = { count: number; trashed: number };

const inEnglish = ({ count, trashed }: AttachmentUsage): string => {
  if (count === 0) return "No note uses it.";
  const notes = `${count} ${count === 1 ? "note" : "notes"}`;
  const use = count === 1 ? "uses" : "use";
  if (trashed === count) return `${notes} in the trash ${use} it.`;
  return trashed > 0 ? `${notes} ${use} it, ${trashed} of them in the trash.` : `${notes} ${use} it.`;
};

const inGerman = ({ count, trashed }: AttachmentUsage): string => {
  if (count === 0) return "Keine Notiz verwendet ihn.";
  const notes = `${count} ${count === 1 ? "Notiz" : "Notizen"}`;
  const use = count === 1 ? "verwendet" : "verwenden";
  if (trashed === count) return `${notes} im Papierkorb ${use} ihn.`;
  return trashed > 0 ? `${notes} ${use} ihn, davon ${trashed} im Papierkorb.` : `${notes} ${use} ihn.`;
};

/** What the command line says before it deletes a file. */
export const attachmentUsageText = (usage: AttachmentUsage) => ({ en: inEnglish(usage), de: inGerman(usage) });
