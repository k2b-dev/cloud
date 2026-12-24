import { expect, spyOn, test } from "bun:test";
import type { User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { notifications } from "@k2b/cloud/services";
import { notificationsService } from "./service";

const user: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Book",
  sn: "Reader",
  displayName: "Book Reader",
  mail: "reader@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const authority: RequestAuthority = {
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "session",
  scopes: [],
};
const id = "6f1c0d2e-0000-4000-8000-000000000009";
test("only senders or admins can read and mutate the exact notification within their credential scope", async () => {
  const get = spyOn(notifications, "getById").mockResolvedValue({
    id,
    type: "email",
    recipient: "reader@example.test",
    subject: "Welcome",
    content: "Hello",
    sentAt: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    sentBy: user.id,
    sentByName: null,
    error: null,
    status: "pending",
  });
  const resend = spyOn(notifications, "resend").mockResolvedValue({ ok: true });
  const update = spyOn(notifications, "update").mockResolvedValue({ ok: true });
  try {
    const api = notificationsService.notification;
    const reader: RequestAuthority = { ...authority, credentialKind: "oauth", scopes: ["read"] };
    expect((await api.get({ id, authority: reader })).ok).toBe(true);
    expect((await api.resend({ id, authority: reader })).ok).toBe(false);
    expect((await api.update({ id, authority: reader, data: { subject: "Changed" } })).ok).toBe(false);
    expect(update).not.toHaveBeenCalled();
    const other = { ...user, id: "22222222-2222-4222-8222-222222222222" };
    const stranger: RequestAuthority = {
      ...authority,
      actor: { kind: "user", user: other },
      accessSubject: { type: "user", userId: other.id },
    };
    expect((await api.get({ id, authority: stranger })).ok).toBe(false);
    expect((await api.resend({ id, authority: stranger })).ok).toBe(false);
    expect((await api.resend({ id: other.id, authority })).ok).toBe(false);
    expect(resend).not.toHaveBeenCalled();
    expect((await api.resend({ id, authority })).ok).toBe(true);
    expect(resend).toHaveBeenCalledWith(id);
    const admin: RequestAuthority = { ...stranger, actor: { kind: "user", user: { ...other, roles: ["admin"] } } };
    const limited: RequestAuthority = { ...admin, credentialKind: "oauth", scopes: ["write"] };
    expect((await api.update({ id, authority: limited, data: { subject: "Draft" } })).ok).toBe(true);
    expect(update).toHaveBeenCalledWith(id, { subject: "Draft" }, { isAdmin: false });
    expect((await api.update({ id, authority: admin, data: { subject: "Changed" } })).ok).toBe(true);
    expect(update).toHaveBeenCalledWith(id, { subject: "Changed" }, { isAdmin: true });
  } finally {
    get.mockRestore();
    resend.mockRestore();
    update.mockRestore();
  }
});
