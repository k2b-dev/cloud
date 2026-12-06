import { expect, test } from "bun:test";
import { codeFolder } from "./code-folder";

test("a Code's folder is the one `cld code pull` writes: by owner and ID, never by title", () => {
  expect(codeFolder({ kind: "person" }, "c_8f2k1m")).toBe("me/c_8f2k1m");
  expect(codeFolder({ kind: "app", appId: "mail" }, "c_8f2k1m")).toBe("mail/c_8f2k1m");
  expect(codeFolder({ kind: "resource", ref: { type: "mail.mailbox", id: "Mb4kd2" } }, "c_8f2k1m")).toBe("mail/Mb4kd2");
  // a resource id that is no plain folder name stands back for the Code's own ID
  expect(codeFolder({ kind: "resource", ref: { type: "mail.mailbox", id: "../escape" } }, "c_8f2k1m")).toBe("mail/@c_8f2k1m");
  // the resource's folder holds another Code already (two resource types share the ID): the Code's own ID
  expect(codeFolder({ kind: "resource", ref: { type: "mail.mailbox", id: "Mb4kd2" } }, "c_8f2k1m", true)).toBe("mail/@c_8f2k1m");
  expect(codeFolder({ kind: "person" }, "c_8f2k1m", true)).toBe("me/c_8f2k1m");
  expect(() => codeFolder({ kind: "app", appId: "../mail" }, "c_8f2k1m")).toThrow();
});
