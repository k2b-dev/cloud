import { describe, expect, test } from "bun:test";
import { groupMessages } from "./messages";

describe("FreeIPA group messages", () => {
  test("keep every locale complete", () => expect(groupMessages.check()).toEqual([]));
  test("say in German whether a group is a POSIX group", () => {
    const { t } = groupMessages.resolve(["de-DE"]);
    expect(t.posix({ gid: "10012" })).toBe("POSIX · GID 10012");
    expect(t.notPosix).toBe("keine POSIX-Gruppe");
  });
});
