import { expect, test } from "bun:test";
import { FolderQuerySchema, FolderSearchQuerySchema, SearchQuerySchema } from "./contracts";

// The browser's listing and search ask for listing facts through their validated query; the capability's search keeps
// its own contract without them.
test("the browser's listing and search take facts=1 and keep their other checks", () => {
  expect(FolderQuerySchema.parse({ facts: "1" }).facts).toBe("1");
  expect(FolderSearchQuerySchema.parse({ q: "angebot", facts: "1" })).toMatchObject({ q: "angebot", facts: "1" });
  expect(FolderSearchQuerySchema.parse({ q: "angebot" }).facts).toBeUndefined();
  expect(FolderSearchQuerySchema.safeParse({ q: "angebot", facts: "yes" }).success).toBe(false);
  // the search's own checks stay: at most eight words
  expect(FolderSearchQuerySchema.safeParse({ q: "a b c d e f g h i", facts: "1" }).success).toBe(false);
  expect("facts" in SearchQuerySchema.shape).toBe(false);
});
