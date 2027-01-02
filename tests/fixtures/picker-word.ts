import { spyOn } from "bun:test";
import { searchPrincipals } from "../../packages/cloud/src/access/principal-search";
import type { AccessMember } from "../../packages/cloud/src/contracts/shared";

/**
 * What the picker says in German under the service account of a saved access, when Core answers the search with the same
 * account. A list of an application compares its own words with this.
 */
export const pickerWord = async (entry: AccessMember | undefined, target: { type: string; id: string }) => {
  if (entry?.principal.type !== "service_account") throw new Error("The access does not belong to a service account");
  const {
    serviceAccountOwner,
    serviceAccountAccess,
    serviceAccountDescription: description = null,
    displayName: name = "",
    principal,
  } = entry;
  const handle = serviceAccountOwner === "code" ? "code-abcdefghjk" : undefined;
  const answer = {
    items: [
      {
        kind: "service_account",
        serviceAccount: { id: principal.serviceAccountId, name, serviceAccountOwner, serviceAccountAccess, description, handle },
      },
    ],
  };
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json(answer), { preconnect: globalThis.fetch.preconnect }),
  );
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new URL("https://cloud.test/") } });
  try {
    const found = await searchPrincipals(handle ?? name, { target, allowAuthenticated: false }, new AbortController().signal, "de");
    return found[0]?.description;
  } finally {
    if (before) Object.defineProperty(globalThis, "window", before);
    else Reflect.deleteProperty(globalThis, "window");
    fetched.mockRestore();
  }
};
