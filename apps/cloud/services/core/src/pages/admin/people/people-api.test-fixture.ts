import { spyOn } from "bun:test";
import { createCoreApiRouter } from "@k2b/cloud/api";
import { session } from "@k2b/cloud/services";
import { user } from "./directory-shell.test-fixture";

const unexpected = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api } = createCoreApiRouter({
  notifications: {
    sendNewBrowserSignIn: unexpected,
    sendMagicLink: unexpected,
    sendIpaLoginHint: unexpected,
    sendPasswordReset: unexpected,
  },
});

/**
 * One request to Core's real accounts API (`path` below `/admin/core/people`) from a signed-in administrator who reads
 * German: for bodies that the API refuses before it asks a service.
 */
export const askPeopleApi = async (method: string, path: string, body: string | null): Promise<Response> => {
  const spies = [
    spyOn(session, "getToken").mockReturnValue("test-session"),
    spyOn(session, "isSharedWorkstation").mockReturnValue(false),
    spyOn(session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId: user.id, sid: "test", authEpoch: 0, kind: "web", expiresAt: "2099-01-01T00:00:00.000Z" },
    }),
  ];
  try {
    return await api.request(`/admin/core/people${path}`, {
      method,
      headers: { "content-type": "application/json", "accept-language": "de" },
      body,
    });
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};
