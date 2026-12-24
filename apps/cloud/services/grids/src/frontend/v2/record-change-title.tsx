import { i18n } from "@k2b/stdlib";

const changes = i18n.define({
  baseLocale: "en",
  messages: {
    en: { insert: "Created {object}", update: "Changed {object}", delete: "Deleted {object}", finalise: "Finalised {object}" },
    de: { insert: "{object} angelegt", update: "{object} geändert", delete: "{object} gelöscht", finalise: "{object} finalisiert" },
  },
});

/** The same action and object in the base summary, beside a record and in its full history. */
export function recordChangeTitle(locale: string, action: "insert" | "update" | "delete" | "finalise", object: string) {
  const [before, after] = changes.resolve([locale]).t[action].split("{object}");
  return (
    <>
      {before}
      <strong>{object}</strong>
      {after}
    </>
  );
}
