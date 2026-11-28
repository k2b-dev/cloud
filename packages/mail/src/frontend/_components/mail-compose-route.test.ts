import { describe, expect, test } from "bun:test";
import {
  mailConversationHref,
  mailDraftHref,
  mailDraftReturnHref,
  mailDraftSeedHref,
  mailtoHandlerTemplate,
  ownWindowOpensSeed,
  registerMailtoHandler,
} from "./mail-compose-route";

describe("Mail compose routes", () => {
  test("an untouched seed opens a window of its own only on v1; on v2 it is saved and opens as a draft", () => {
    const untouched = { seed: true, draft: false, unsaved: false };
    expect(ownWindowOpensSeed({ ...untouched, v2: false })).toBe(true);
    expect(ownWindowOpensSeed({ ...untouched, v2: true })).toBe(false);
    // typed text, or a draft already saved, always goes through the draft
    expect(ownWindowOpensSeed({ ...untouched, unsaved: true, v2: false })).toBe(false);
    expect(ownWindowOpensSeed({ ...untouched, draft: true, v2: false })).toBe(false);
    expect(ownWindowOpensSeed({ seed: false, draft: false, unsaved: false, v2: false })).toBe(false);
  });

  test("keeps explicit internal return destinations and rejects external destinations", () => {
    const mailboxId = "Box001";
    expect(mailDraftReturnHref(`/app/mail/${mailboxId}?conversation=one#message`, mailboxId)).toBe(
      `/app/mail/${mailboxId}?conversation=one#message`,
    );
    expect(mailDraftReturnHref(`/app/mail/${mailboxId}/automations`, mailboxId)).toBe(`/app/mail/${mailboxId}/automations`);
    expect(mailDraftReturnHref("/app/contacts?contact=AbCd12", mailboxId)).toBe("/app/contacts?contact=AbCd12");
    expect(mailDraftReturnHref("//attacker.example/path", mailboxId)).toBe(`/app/mail/${mailboxId}`);
    expect(mailDraftReturnHref("https://attacker.example/path", mailboxId)).toBe(`/app/mail/${mailboxId}`);
    expect(mailDraftReturnHref("http://[", mailboxId)).toBe(`/app/mail/${mailboxId}`);
  });

  test("builds canonical draft and pop-out URLs", () => {
    const mailboxId = "Box001";
    const draftId = "Draft1";
    expect(mailDraftHref(mailboxId, draftId, `/app/mail/${mailboxId}?view=mine`)).toBe(
      `/app/mail/${mailboxId}/compose/${draftId}?return=%2Fapp%2Fmail%2F${mailboxId}%3Fview%3Dmine`,
    );
    expect(
      mailDraftHref(mailboxId, draftId, `/app/mail/${mailboxId}`, {
        popout: true,
      }),
    ).toContain("&window=1");
    expect(mailDraftSeedHref(mailboxId, draftId, `/app/mail/${mailboxId}?view=mine`)).toBe(
      `/app/mail/${mailboxId}/compose/local/${draftId}?return=%2Fapp%2Fmail%2F${mailboxId}%3Fview%3Dmine`,
    );
    expect(
      mailDraftSeedHref(mailboxId, draftId, `/app/mail/${mailboxId}`, {
        popout: true,
      }),
    ).toContain("&window=1");
  });

  test("opens a conversation in the current mailbox workspace context", () => {
    expect(mailConversationHref("Box001", "Conv02", "/app/mail/Box001?view=mine&conversation=Conv01&message=Msg01#message")).toBe(
      "/app/mail/Box001?view=mine&conversation=Conv02",
    );
    expect(mailConversationHref("Box001", "Conv02", "https://attacker.example/path")).toBe("/app/mail/Box001?conversation=Conv02");
  });

  test("never returns to another host, whatever the dot segments resolve to", () => {
    for (const target of ["/.//attacker.example/x", "/%2e//attacker.example", "/app/..//attacker.example"]) {
      expect(mailDraftReturnHref(target, "Box001")).toBe("/app/mail/Box001");
      expect(mailConversationHref("Box001", "Conv02", target)).toBe("/app/mail/Box001?conversation=Conv02");
    }
  });

  test("a completed compose returns to an explicit cross-app context without adding Mail state", () => {
    expect(mailConversationHref("Box001", "Conv02", "/app/contacts?contact=AbCd12#details")).toBe("/app/contacts?contact=AbCd12#details");
  });

  test("registers the same-origin mailto landing route and degrades safely", () => {
    const calls: Array<[string, string | URL]> = [];
    expect(
      registerMailtoHandler(
        {
          registerProtocolHandler: (scheme, url) => calls.push([scheme, url]),
        },
        "https://cloud.example/",
      ),
    ).toEqual({ kind: "requested" });
    expect(calls).toEqual([["mailto", "https://cloud.example/app/mail/compose?mailto=%s"]]);
    expect(mailtoHandlerTemplate("https://cloud.example")).toBe("https://cloud.example/app/mail/compose?mailto=%s");
    expect(registerMailtoHandler({}, "https://cloud.example")).toEqual({
      kind: "unsupported",
    });
    expect(
      registerMailtoHandler(
        {
          registerProtocolHandler: () => {
            throw new DOMException("Denied", "SecurityError");
          },
        },
        "https://cloud.example",
      ),
    ).toEqual({ kind: "failed" });
  });
});
