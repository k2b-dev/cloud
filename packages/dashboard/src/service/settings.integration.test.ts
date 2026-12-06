import { expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { testFor } from "../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import { adoptMigratedBoard, getUserSettings, saveUserSettings } from "./settings";

const dbTest = testFor("database");

const withUser = async (run: (userId: string) => Promise<void>) => {
  await migrate();
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users(uid, provider, profile, display_name)
    VALUES (${`dashboard-settings-${crypto.randomUUID()}`}, 'local', 'user', 'Dashboard settings test')
    RETURNING id
  `;
  try {
    await run(user!.id);
  } finally {
    await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
  }
};

const shortcut = { id: "handbook", kind: "link" as const, title: "Handbook", href: "https://example.com", icon: "ti ti-book" };

dbTest("a person without settings follows the default board; a saved board and its return to the default persist", async () => {
  await withUser(async (userId) => {
    expect(await getUserSettings(userId)).toEqual({ exists: false, settings: { shortcuts: [], board: null }, legacy: null });

    const board = [
      {
        id: "spaces/today",
        key: "spaces/today",
        size: "large" as const,
        settings: { space: { type: "spaces.space", id: "home", title: "Home" }, done: true },
      },
      { id: "weather/current", key: "weather/current", size: "small" as const },
    ];
    await saveUserSettings(userId, { shortcuts: [shortcut], board });
    // The migration runs on every start and keeps what is stored.
    await migrate();
    expect(await getUserSettings(userId)).toEqual({ exists: true, settings: { shortcuts: [shortcut], board }, legacy: null });

    await saveUserSettings(userId, { shortcuts: [shortcut], board: [] });
    expect((await getUserSettings(userId)).settings.board).toEqual([]);

    await saveUserSettings(userId, { shortcuts: [], board: null });
    expect(await getUserSettings(userId)).toEqual({ exists: true, settings: { shortcuts: [], board: null }, legacy: null });
  });
});

dbTest("settings from before widgets had sizes become a board once, and never overwrite a board saved meanwhile", async () => {
  await withUser(async (userId) => {
    const layout = { widgets: [{ key: "weather/current", zone: "context", span: "standard" }], order: ["weather/current", "spaces/today"] };
    await sql`
      INSERT INTO dashboard.user_settings (user_id, gradient, hidden_widgets, shortcuts, widget_layout)
      VALUES (${userId}, 'sunset', ARRAY['quotes/quote']::text[], ${JSON.stringify([shortcut])}::jsonb, ${JSON.stringify(layout)}::jsonb)
    `;
    const stored = await getUserSettings(userId);
    expect(stored.settings).toEqual({ shortcuts: [shortcut], board: null });
    expect(stored.legacy).toEqual({
      hiddenWidgets: ["quotes/quote"],
      widgets: [{ key: "weather/current", zone: "context", span: "standard" }],
      order: ["weather/current", "spaces/today"],
    });

    const migrated = [
      { id: "spaces/today", key: "spaces/today", size: "large" as const },
      { id: "weather/current", key: "weather/current", size: "small" as const },
    ];
    expect(await adoptMigratedBoard(userId, migrated)).toEqual({ shortcuts: [shortcut], board: migrated });
    expect(await getUserSettings(userId)).toEqual({ exists: true, settings: { shortcuts: [shortcut], board: migrated }, legacy: null });

    // A second conversion, such as from a page that loaded at the same time, keeps the board that is stored.
    expect(await adoptMigratedBoard(userId, [{ id: "notebooks/recent", key: "notebooks/recent", size: "medium" }])).toEqual({
      shortcuts: [shortcut],
      board: migrated,
    });

    // A conversion that started before a return to the default board was saved does not bring the old board back,
    // and returns the shortcuts saved with it rather than the ones its page read before.
    const handbook = { ...shortcut, id: "handbook-2", title: "Handbook 2" };
    await saveUserSettings(userId, { shortcuts: [handbook], board: null });
    expect(await adoptMigratedBoard(userId, migrated)).toEqual({ shortcuts: [handbook], board: null });
    expect((await getUserSettings(userId)).settings.board).toBeNull();

    // Saving the default board again clears the old settings too, so they are not converted a second time.
    await sql`UPDATE dashboard.user_settings SET hidden_widgets = ARRAY['quotes/quote']::text[] WHERE user_id = ${userId}`;
    await saveUserSettings(userId, { shortcuts: [shortcut], board: null });
    expect((await getUserSettings(userId)).legacy).toBeNull();
  });
});

dbTest("stored boards from before entry ids read back with the key as id", async () => {
  await withUser(async (userId) => {
    const board = [{ key: "weather/current", size: "small" }];
    await sql`INSERT INTO dashboard.user_settings (user_id, board) VALUES (${userId}, ${JSON.stringify(board)}::jsonb)`;
    expect((await getUserSettings(userId)).settings.board).toEqual([{ id: "weather/current", key: "weather/current", size: "small" }]);
  });
});

dbTest("widgets and shortcuts of a renamed application follow it to its new ID on the next start", async () => {
  await withUser(async (userId) => {
    const layout = { widgets: [{ key: "ipa-hosts/sync", zone: "context", span: "standard" }], order: ["ipa-hosts/sync"] };
    const board = [
      { id: "hosts", key: "ipa-hosts/sync", size: "medium" },
      { id: "weather/current", key: "weather/current", size: "small" },
    ];
    const shortcuts = [shortcut, { id: "hosts", kind: "app", appId: "ipa-hosts" }];
    // Shortcuts as plain JSON; the layout and the board as a JSON string inside jsonb, as earlier writes stored them.
    await sql`
      INSERT INTO dashboard.user_settings (user_id, hidden_widgets, shortcuts, widget_layout, board)
      VALUES (${userId}, ARRAY['ipa-hosts/sync', 'quotes/quote']::text[], ${JSON.stringify(shortcuts)}::text::jsonb,
        to_jsonb(${JSON.stringify(layout)}::text), to_jsonb(${JSON.stringify(board)}::text))
    `;
    await migrate();
    await migrate();
    const [row] = await sql<{ board: unknown; shortcuts: unknown; hidden: string[]; layout: unknown }[]>`
      SELECT board, shortcuts, hidden_widgets AS hidden, widget_layout AS layout FROM dashboard.user_settings WHERE user_id = ${userId}`;
    expect(row).toEqual({
      board: [
        { id: "hosts", key: "freeipa/sync", size: "medium" },
        { id: "weather/current", key: "weather/current", size: "small" },
      ],
      shortcuts: [shortcut, { id: "hosts", kind: "app", appId: "freeipa" }],
      hidden: ["freeipa/sync", "quotes/quote"],
      layout: { widgets: [{ key: "freeipa/sync", zone: "context", span: "standard" }], order: ["freeipa/sync"] },
    });
  });
});
