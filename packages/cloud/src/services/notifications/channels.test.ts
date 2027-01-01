import { describe, expect, spyOn, test } from "bun:test";
import { getNotificationChannel, registerNotificationChannel } from "./channels";
import * as emailMail from "./email-mail";

describe("notification channel drivers", () => {
  test("creates repeated email payloads without a notification-owned Message-ID", async () => {
    const driver = getNotificationChannel("email");
    if (!driver) throw new Error("Email notification driver is not registered");
    const [destination] = await driver.resolveDestinations({ userId: null, email: "user@example.test" });
    if (!destination) throw new Error("Email notification destination was not resolved");
    const event = { id: "82de6a89-53ed-4b96-a7b7-55ce46ad1cb0", definitionId: "test.email" };

    const first = driver.createPayload({ presentation: { title: "Test" }, destination, event });
    const second = driver.createPayload({ presentation: { title: "Test" }, destination, event });

    expect(first).toEqual({ to: "user@example.test", subject: "Test", content: undefined, rawHtml: undefined });
    expect(first).not.toHaveProperty("messageId");
    expect(second).toEqual(first);
  });

  test("keeps the language in which the notification was written", async () => {
    const driver = getNotificationChannel("email")!;
    const payload = driver.createPayload({
      presentation: { title: "Test" },
      locale: "de",
      destination: { key: "email:one", label: "Email", context: { email: "user@example.test" } },
      event: { id: "82de6a89-53ed-4b96-a7b7-55ce46ad1cb0", definitionId: "test.email" },
    });
    const send = spyOn(emailMail, "sendNotificationMail").mockRejectedValue(new Error("stop here"));
    try {
      await expect(driver.deliver(payload)).rejects.toThrow("stop here");
      expect(send.mock.calls[0]![2]).toMatchObject({ locale: "de" });
    } finally {
      send.mockRestore();
    }
  });

  test("rejects channel ids that cannot be used as stable registry keys", () => {
    expect(() =>
      registerNotificationChannel({
        id: " Browser ",
        resolveDestinations: async () => [],
        createPayload: () => ({}),
        deliver: async () => undefined,
      }),
    ).toThrow("lowercase identifier");
  });
});
