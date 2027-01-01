import { expect, test } from "bun:test";
import { handWrittenDispositions } from "./content-disposition";

test("a name put into the header by hand is found by its line", () => {
  const source = [
    '"Content-Disposition": `attachment; filename="${space.name}.ics"`,',
    '"Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`,',
    "const value = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;",
    "const plain = `attachment; filename=${name}`;",
    `headers.set("content-disposition", 'attachment; filename="' + name + '"');`,
    'const joined = "attachment; filename=" + name;',
  ].join("\n");
  expect(handWrittenDispositions(source)).toEqual([1, 2, 3, 4, 5, 6]);
});

test("a fixed name, the function, a reader, SQL, and the parts of a mail or a form upload pass", () => {
  const source = [
    `"Content-Disposition": 'attachment; filename="files.zip"',`,
    '"Content-Disposition": contentDisposition(`${space.name}.ics`, "attachment"),',
    "await sql`UPDATE templates SET name=${name},filename=${filename}`;",
    `/filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "");`,
    '`--${boundary}\\r\\nContent-Disposition: form-data; name="file"; filename="${name}"\\r\\n`',
    '`Content-Disposition: attachment; filename="${name}"`',
  ].join("\n");
  expect(handWrittenDispositions(source)).toEqual([]);
});
