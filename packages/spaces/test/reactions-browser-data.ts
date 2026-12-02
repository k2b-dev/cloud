import type { SpaceItemReaction } from "../src/contracts";

/** Invented people, shared by the page's initial snapshot and the test API. */
export const initialReactions: SpaceItemReaction[] = [
  {
    emoji: "👍",
    count: 3,
    own: true,
    people: [
      { kind: "user", id: "11111111-1111-4111-8111-111111111111", displayName: "Kim Example" },
      { kind: "user", id: "22222222-2222-4222-8222-222222222222", displayName: "Sam Example" },
    ],
  },
  {
    emoji: "🎉",
    count: 1,
    own: false,
    people: [{ kind: "user", id: "33333333-3333-4333-8333-333333333333", displayName: "Robin Example" }],
  },
];
