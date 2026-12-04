import { expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { renderToString } from "solid-js/web";
import ItemReactions from "../src/frontend/[id]/_components/shared/reactions/ItemReactions.port";
import { createReactionToasts } from "../src/frontend/[id]/_components/shared/reactions/reaction-toasts";
import { initialReactions } from "./reactions-browser-data";

for (const [locale, label, add] of [
  ["en", "Reactions", "Add reaction"],
  ["de", "Reaktionen", "Reaktion hinzufügen"],
] as const) {
  test(`${locale}: the server sends the same chips, counts and add control as the first browser render`, () => {
    const html = renderToString(() => (
      <LocaleProvider locale={locale}>
        <ItemReactions spaceId="Space1" itemId="Item05" reactions={initialReactions} canReact notices={createReactionToasts()} />
      </LocaleProvider>
    ));
    expect(html).toContain('data-k2-part="Reactions"');
    expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain(`aria-label="${add}"`);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("👍");
    expect(html).toContain("🎉");
    expect(html).toMatch(/class="k2-reaction-count"[^>]*>3</);
    expect(html).toMatch(/class="k2-reaction-count"[^>]*>1</);
    expect(html).not.toContain('data-k2-part="EmojiPicker"');
  });
}
