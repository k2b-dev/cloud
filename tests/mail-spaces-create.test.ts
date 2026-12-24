import { beforeEach, expect, mock, test } from "bun:test";
import { spacesCapabilities } from "../apps/cloud/services/spaces/src/capabilities";
import { compileCapabilityManifest } from "../packages/cloud/src/capabilities/testing";

// Keep the capability transport fixture inside its own process so the shared
// root test run never replaces the real capability server used by other suites.
if (process.env.MAIL_SPACES_CREATE_CHILD !== "1") {
  test("Mail creates Spaces events through the current capability contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, MAIL_SPACES_CREATE_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
  }, 60_000);
} else {
  const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
  const calls: Array<{ capabilityId: string; idempotencyKey?: string }> = [];
  mock.module(new URL("../packages/cloud/src/capabilities/server.ts", import.meta.url).pathname, () => ({
    getCapabilityCatalogApp: async () => ({ ok: true, data: { manifest } }),
    invokeCapabilityWithDataSchema: async (call: { capabilityId: string; idempotencyKey?: string }) => {
      const action = manifest.actions.find((entry) => entry.localId === call.capabilityId);
      expect(action).toBeDefined();
      if (action?.idempotency === "required") expect(call.idempotencyKey).toBeTruthy();
      calls.push(call);
      return { ok: true, data: { data: { id: "Event1" } } };
    },
  }));
  const { createCalendarEvent, createSpaceEventOnce, getSpacesMailIntegrationAvailability } = await import(
    "../apps/cloud/services/mail/src/service/app-integrations"
  );
  beforeEach(() => {
    calls.length = 0;
  });

  test("Mail discovery accepts the current Spaces context contract", async () => {
    expect((await getSpacesMailIntegrationAvailability(null)).context).toBe(true);
  });

  test("automations retain their durable key while using the current event action", async () => {
    await createSpaceEventOnce({ spaceId: "Space1", title: "Meeting" }, "workflow-step-key", {});
    expect(calls[0]).toMatchObject({ capabilityId: "event.create", idempotencyKey: "workflow-step-key" });
  });

  test("manual composer supplies request keys and generates a fallback key", async () => {
    const request = { requestId: crypto.randomUUID() };
    await createCalendarEvent(
      { spaceId: "Space1", columnId: "Column", title: "Meeting", startsAt: "2026-09-14T10:00:00Z", endsAt: "2026-09-14T11:00:00Z" },
      request,
    );
    await createCalendarEvent(
      { spaceId: "Space1", columnId: "Column", title: "Meeting", startsAt: "2026-09-14T10:00:00Z", endsAt: "2026-09-14T11:00:00Z" },
      {},
    );
    expect(calls.map((call) => call.capabilityId)).toEqual(["event.create", "event.create"]);
    expect(calls[0]?.idempotencyKey).toBe(request.requestId);
    expect(calls[1]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });
}
