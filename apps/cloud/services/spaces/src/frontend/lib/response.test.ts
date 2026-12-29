import { describe, expect, test } from "bun:test";
import { ChangedMeanwhileError, changedMeanwhile, readResponseError, readSaveError } from "./response";

describe("readResponseError", () => {
  test("returns an API message when present", async () => {
    const response = new Response(JSON.stringify({ message: "Status cannot be deleted" }), {
      headers: { "content-type": "application/json" },
      status: 400,
    });

    expect(await readResponseError(response, "Request failed")).toBe("Status cannot be deleted");
  });

  test("uses stable user copy for non-JSON upstream failures", async () => {
    const response = new Response("Bad Gateway", { status: 502 });

    expect(await readResponseError(response, "Could not load workspace route")).toBe("Could not load workspace route");
  });
});

test("only the server's code says that someone else changed a text; other refusals keep their words", async () => {
  const say = {
    changed: { TITLE_CONFLICT: "Someone changed the title.", RECURRENCE_CONFLICT: "Someone changed the repetition." },
    failed: "Failed to update",
  };
  const read = (response: Response) => readSaveError(response, say);
  const refused = await read(Response.json({ code: "TITLE_CONFLICT", message: "Title changed" }, { status: 409 }));
  expect(refused).toBeInstanceOf(ChangedMeanwhileError);
  expect(refused).toMatchObject({ message: "Someone changed the title.", code: "TITLE_CONFLICT" });
  expect(await read(Response.json({ code: "RECURRENCE_CONFLICT", message: "Repetition changed" }, { status: 409 }))).toMatchObject({
    message: "Someone changed the repetition.",
    code: "RECURRENCE_CONFLICT",
  });
  for (const [response, message] of [
    [Response.json({ message: "Item moved to another Space" }, { status: 409 }), "Item moved to another Space"],
    [Response.json({ code: "DESCRIPTION_CONFLICT", message: "Description changed" }, { status: 409 }), "Description changed"],
    [new Response("Bad Gateway", { status: 502 }), "Failed to update"],
  ] as const) {
    const error = await read(response);
    expect(error).not.toBeInstanceOf(ChangedMeanwhileError);
    expect(error.message).toBe(message);
  }
});

test("a notice names a text that is known to have changed, and says so when only the refusal is known", () => {
  expect(changedMeanwhile("Old", "New", true)).toBe("named");
  expect(changedMeanwhile("Old", "New", false)).toBe("named");
  expect(changedMeanwhile("Old", null, false)).toBe("named");
  expect(changedMeanwhile("Old", "Old", true)).toBe("unread");
  expect(changedMeanwhile("Old", "Old", false)).toBeUndefined();
});
