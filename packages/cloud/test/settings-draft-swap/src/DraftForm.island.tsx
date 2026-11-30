import { createSettingsDraft } from "../../../src/ssr/settings-draft";

/** A settings form as an app builds one: one field, saved with the level head's button (never in this test). */
export default function DraftForm() {
  const form = createSettingsDraft<{ name: string }>({
    initial: { name: "Musterverein" },
    locale: () => "en",
    save: async (value) => value,
    changes: (draft, stored) => (draft.name === stored.name ? 0 : 1),
  });
  return (
    <label>
      Club name
      <input name="name" value={form.draft().name} onInput={(event) => form.update({ name: event.currentTarget.value })} />
    </label>
  );
}
