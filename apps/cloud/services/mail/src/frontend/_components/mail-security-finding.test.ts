import { expect, test } from "bun:test";
import { forwardLeavesAttachmentsOut } from "./mail-security-finding";

const attachment = { id: "Att1" };
const restricted = { attachments: [attachment], attachmentsState: "complete" as const, security: { linksDisabled: true } };

test("a forward of a message whose links a policy turns off goes without its attachments", () => {
  expect(forwardLeavesAttachmentsOut("forward", restricted)).toBe(true);
});

test("a reply, a clear message or one without attachments says nothing", () => {
  expect(forwardLeavesAttachmentsOut("reply", restricted)).toBe(false);
  expect(forwardLeavesAttachmentsOut("forward", { ...restricted, security: { linksDisabled: false } })).toBe(false);
  expect(forwardLeavesAttachmentsOut("forward", { ...restricted, security: undefined })).toBe(false);
  expect(forwardLeavesAttachmentsOut("forward", { ...restricted, attachments: [] })).toBe(false);
  expect(forwardLeavesAttachmentsOut("forward", null)).toBe(false);
});

test("a forward says that attachments Mail cannot load are missing, and waits for those that still load", () => {
  const clear = { attachments: [attachment], security: null };
  expect(forwardLeavesAttachmentsOut("forward", { ...clear, attachmentsState: "failed" })).toBe(true);
  expect(forwardLeavesAttachmentsOut("forward", { ...clear, attachments: [], attachmentsState: "failed" })).toBe(true);
  expect(forwardLeavesAttachmentsOut("forward", { ...clear, attachmentsState: "too_large" })).toBe(true);
  expect(forwardLeavesAttachmentsOut("forward", { ...clear, attachmentsState: "loading" })).toBe(false);
  expect(forwardLeavesAttachmentsOut("reply", { ...clear, attachmentsState: "too_large" })).toBe(false);
});
