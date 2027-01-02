import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiConversations } from "@k2b/cloud/ai";
import { accounts } from "@k2b/cloud/services";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import * as network from "@k2b/cloud/services/network-security";
import { firecrawl } from "../../../../../../scripts/fixtures/web-reader";
import routes from ".";

suiteFor(
  "database",
  "nats",
  "valkey",
)("Assistant web-reader credential effects", () => {
  test(
    "Read results never change provenance or a later website approval",
    () =>
      withAdminOAuth(
        async ({ userId, readHeaders, sessionHeaders }) => {
          const user = await accounts.users.get({ id: userId });
          const sessionToken = sessionHeaders.cookie?.replace("session_token=", "");
          if (!user || !sessionToken) throw new Error("Missing fixture");
          const keys = await personalApiKeys(userId, sessionToken);
          const chat = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
          const url = "https://example.com/article";
          const linked = "https://example.org/private-decision";
          const spies = [
            spyOn(firecrawl, "isCloudAiFirecrawlConfigured").mockResolvedValue(true),
            spyOn(firecrawl, "runCloudAiWebExtract").mockResolvedValue({
              url,
              title: "Article",
              content: `Article [next](${linked})`,
              truncated: false,
            }),
            spyOn(network, "resolvePublicNetworkAddresses").mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
          ];
          let questions = 0;
          const decision = () =>
            firecrawl.authorizeWebRead("page", linked, {
              actor: { kind: "user", user },
              conversationId: chat.id,
              requestApproval: async () => {
                questions++;
                return false;
              },
            });
          const read = (headers: Record<string, string>) =>
            routes.request(`/workspace/conversations/${chat.shortId}/web-reader`, {
              method: "POST",
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify({ url, confirmed: true }),
            });
          try {
            for (const headers of [keys.read, readHeaders]) {
              const before = await sql`SELECT * FROM ai.web_addresses WHERE conversation_id=${chat.id}::uuid ORDER BY address`;
              await expect(decision()).rejects.toThrow("did not allow");
              const response = await read(headers);
              expect(response.status).toBe(200);
              expect((await response.json()).status).toBe("ready");
              expect(await sql`SELECT * FROM ai.web_addresses WHERE conversation_id=${chat.id}::uuid ORDER BY address`).toEqual(before);
              await expect(decision()).rejects.toThrow("did not allow");
            }
            expect(questions).toBe(4);
            expect((await read(keys.write)).status).toBe(200);
            await decision();
            expect(questions).toBe(4);
          } finally {
            for (const spy of spies) spy.mockRestore();
            await sql`DELETE FROM ai.conversations WHERE id=${chat.id}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id=${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30000,
  );
});
