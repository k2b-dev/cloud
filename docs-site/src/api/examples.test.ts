import { expect, test } from "bun:test";
import { readApi } from "./catalog";
import { requestExamples } from "./examples";

function examples(operation: object, schemas?: object) {
  const api = readApi("sample", {
    info: { title: "Sample" },
    servers: [{ url: "/api/sample" }],
    paths: { "/{name}": { post: { parameters: [{ name: "name", in: "path", example: "a/b" }], ...operation } } },
    components: { schemas },
  });
  return requestExamples(api, api.operations[0]);
}

test("both clients send the same required inputs without interpolating examples as code", async () => {
  const input = "Sam's $variable $(echo unexpected) `echo shell` </code>\n";
  const { ts, curl } = examples({
    parameters: [
      { in: "path", name: "name", example: "a/b" },
      { in: "query", name: "q", required: true, example: "a + b&c" },
      { in: "query", name: "unused" },
    ],
    security: [{ bearerAuth: [] }],
    requestBody: {
      content: {
        "application/json": { schema: { type: "object", properties: { title: { example: input }, optional: {} }, required: ["title"] } },
      },
    },
  });
  // Capture argv in a shell function and shadow fetch. Neither example may make a network request.
  const shell = Bun.spawnSync(["sh", "-c", `curl() { printf '%s\\0' "$@"; }\n${curl}`], { env: { CLOUD_TOKEN: "sample" } });
  expect(shell.exitCode).toBe(0);
  const args = shell.stdout.toString().split("\0");
  const url = "https://cloud.example/api/sample/a%2Fb?q=a+%2B+b%26c";
  expect(args.slice(0, 3)).toEqual(["--request", "POST", url]);
  expect(args).toContain("Authorization: Bearer sample");
  expect(JSON.parse(args[args.indexOf("--data-raw") + 1])).toEqual({ title: input });
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `const fetch = (url, init) => { console.log(JSON.stringify({ url, ...init })); return { ok: true }; };\n${ts}`,
    ],
    { env: { CLOUD_TOKEN: "sample" } },
  );
  expect(result.exitCode).toBe(0);
  const sent = JSON.parse(result.stdout.toString());
  expect(sent.url).toBe(url);
  expect(sent.headers.Authorization).toBe("Bearer sample");
  expect(JSON.parse(sent.body)).toEqual({ title: input });
});

test("shared schemas can recur and optional update properties still yield an editable body", () => {
  const ref = { $ref: "#/components/schemas/Node" };
  const data = examples(
    { security: [], requestBody: { content: { "application/json": { schema: ref } } } },
    { Node: { properties: { id: { readOnly: true }, next: ref } } },
  );
  expect(data.ts).toContain('"next": null');
  expect(data.ts).not.toContain("CLOUD_TOKEN");
  expect(data.curl).not.toContain("Authorization");
});

test("file uploads and binary requests use local files and let the client set multipart boundaries", () => {
  const upload = (mime: string, schema: object) => examples({ requestBody: { content: { [mime]: { schema } } } });
  const binary = { type: "string", format: "binary" };
  const { ts, curl } = upload("multipart/form-data", {
    required: ["files", "operation"],
    properties: { files: { type: "array", items: binary }, operation: { enum: ["merge"] } },
  });
  expect(ts).toContain('form.append("files", await openAsBlob(');
  expect(ts).not.toContain("Content-Type");
  expect(curl).toContain("--form 'files=@./upload.bin'");
  expect(curl).toContain("--form-string 'operation=merge'");
  const raw = upload("application/octet-stream", binary);
  expect(raw.ts).toContain("body: await openAsBlob");
  expect(raw.curl).toContain("--data-binary '@./upload.bin'");
});
