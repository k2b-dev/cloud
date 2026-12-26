import { expect, test } from "bun:test";
import { invitationHtml } from "./invitation";
import { maintenanceGameMessages } from "./messages";

test("every word exists in German and English", () => {
  expect(maintenanceGameMessages.check()).toEqual([]);
});

test("the invitation escapes its words", () => {
  const { t } = maintenanceGameMessages.resolve(["de"]);
  expect(invitationHtml({ ...t, start: 'a"b', play: "<i>" })).not.toContain("<i>");
  expect(invitationHtml(t)).toContain(`aria-label="${t.start}"`);
});
