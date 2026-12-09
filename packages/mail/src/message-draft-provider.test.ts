import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { messageDraftsIssues } from "@k2b/cloud/contracts";
import { mailCapabilities } from "./capabilities";

// #4777: Mail offers Cloud's messageDrafts role, so other apps draft a message without naming Mail.
test("Mail declares the message-drafts role, and it matches the contract", () => {
  const manifest = compileCapabilityManifest("mail", mailCapabilities);
  expect(manifest.messageDrafts).toEqual({ senders: "message-draft.senders", create: "message-draft.create" });
  expect(messageDraftsIssues(manifest)).toEqual([]);
});
