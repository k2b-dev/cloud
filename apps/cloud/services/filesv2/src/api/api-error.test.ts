import { expect, test } from "bun:test";
import { FilegateError } from "@k2b/filegate";
import { FilesError } from "../service";
import { relativePath } from "../service/paths";
import { apiError, describeError } from "./api-error";
import { errorMessage } from "./messages";

test("each failing step keeps its own code: template, storage, coordination, and Cloud defects", () => {
  expect(apiError(new FilesError("template_missing", 503))).toEqual({ code: "template_missing", status: 503 });
  expect(apiError(new FilesError("operation_busy", 503))).toEqual({ code: "operation_busy", status: 503 });
  expect(apiError(new FilesError("path_conflict", 409))).toEqual({ code: "path_conflict", status: 409 });
  expect(apiError(new FilegateError(502, "http_error", "Bad Gateway"))).toEqual({ code: "unavailable", status: 503 });
  expect(apiError(new FilegateError(412, "precondition_failed", ""))).toEqual({ code: "write_conflict", status: 409 });
  expect(apiError(new FilegateError(403, "permission_denied", ""))).toEqual({ code: "forbidden", status: 403 });
  expect(apiError(new Error("Asset path escapes src/assets: templates/empty.odt"))).toEqual({ code: "internal", status: 500 });
  expect(apiError(new TypeError("fetch failed"))).toEqual({ code: "internal", status: 500 });
});

test("storage deadlines are unavailable while other aborts remain internal", () => {
  expect(apiError(new DOMException("The operation timed out.", "TimeoutError"))).toEqual({ code: "unavailable", status: 503 });
  expect(apiError(new DOMException("The operation was aborted.", "AbortError"))).toEqual({ code: "internal", status: 500 });
});

test("the log entry names the underlying cause", () => {
  const error = new FilesError("template_missing", 503, { cause: new Error("No template at /app/assets/templates/empty.odt") });
  expect(describeError(error)).toEqual({
    name: "FilesError",
    message: "template_missing",
    cause: { name: "Error", message: "No template at /app/assets/templates/empty.odt" },
  });
  expect(describeError(new FilegateError(502, "http_error", "Bad Gateway"))).toEqual({
    name: "FilegateError",
    message: "Bad Gateway",
    status: 502,
    filegateCode: "http_error",
  });
});

test("a refused control character keeps the code of a path and says what is wrong", () => {
  for (const path of ["Icon\r", "a\nb/c.txt", "\x7f"]) {
    let refused: unknown;
    try {
      relativePath(path);
    } catch (error) {
      refused = error;
    }
    expect(apiError(refused)).toEqual({ code: "invalid_path", status: 400 });
    expect(refused).toMatchObject({ text: "control_character" });
  }
  expect(() => relativePath("a//b")).toThrow(expect.objectContaining({ code: "invalid_path", text: undefined }));
  expect(errorMessage("control_character", "en")).toBe("The name contains a control character.");
  expect(errorMessage("control_character", "de")).toBe("Der Name enthält ein Steuerzeichen.");
});

test("unreadable configuration keeps its conflict code and status", () => {
  expect(apiError(new FilesError("configuration_unreadable", 409))).toEqual({ code: "configuration_unreadable", status: 409 });
});

test.each(["activity_scope_missing", "activity_scope_mismatch"])("%s is an internal failure with generic localized feedback", (code) => {
  expect(apiError(new FilesError(code, 500))).toEqual({ code, status: 500 });
  expect(errorMessage(code, "en")).toBe("Files could not complete this operation. Try again.");
  expect(errorMessage(code, "de")).toBe("Dateien konnte diese Aktion nicht abschließen. Versuche es erneut.");
});
