import { expect, spyOn, test } from "bun:test";
import { notifications } from "@k2b/cloud/services";
import * as links from "../../notifications";
import { requestDeps } from "./deps";

test("the sign-in mail leads through the login to the request page with a fresh sign-in", async () => {
  const url = spyOn(links, "cloudUrl").mockResolvedValue("https://cloud.example.test");
  const send = spyOn(notifications, "send").mockResolvedValue({ id: "event", status: "queued" } as never);
  try {
    expect(await requestDeps.mail.signIn("ada@example.test", "de")).toBe(true);
    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: { link: "https://cloud.example.test/auth/login?redirectTo=%2Fshare%2Ffreeipa%2Frequest%3Freauthenticate%3D1" },
      }),
    );
  } finally {
    url.mockRestore();
    send.mockRestore();
  }
});
