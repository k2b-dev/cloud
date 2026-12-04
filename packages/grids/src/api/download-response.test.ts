import { expect, test } from "bun:test";
import { fileResponse } from "./download-response";

test("artifact downloads preserve their media type and prevent content sniffing", async () => {
  const bytes = new TextEncoder().encode("amount\n12.30\n");
  const response = fileResponse(bytes, "Auslagen.csv", "text/csv");
  expect(response.headers.get("Content-Type")).toBe("text/csv");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Content-Disposition")).toContain('filename="Auslagen.csv"');
  expect(await response.text()).toBe("amount\n12.30\n");
});

test("an absent filename does not mislabel a non-PDF artifact", () => {
  const response = fileResponse(new Uint8Array(), "", "application/json");
  expect(response.headers.get("Content-Disposition")).toContain('filename="document"');
});

test("a file's name reaches the header only encoded (RFC 6266), never raw", () => {
  const response = fileResponse(new Uint8Array(), 'Bericht "Q4"; Zähler.pdf', "application/pdf");
  const header = response.headers.get("Content-Disposition")!;
  expect(header).toBe("attachment; filename=\"Bericht -Q4-; Zahler.pdf\"; filename*=UTF-8''Bericht%20-Q4-%3B%20Z%C3%A4hler.pdf");
});
