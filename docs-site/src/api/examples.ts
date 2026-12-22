import { type Api, type ApiOperation, entries, record, resolveRef, text } from "./catalog";

// Examples are editable starters. Never copy a deployment origin, a session or a credential into the page.
const origin = "https://cloud.example";
const shell = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const fileName = "./upload.bin";

function example(api: Api, value: unknown, name: string, parents: object[] = []): unknown {
  const schema = resolveRef(api.document, value);
  if (parents.includes(schema)) return null;
  const branch = [...parents, schema];
  const sample = schema.example ?? schema.const ?? schema.default;
  if (sample !== undefined) return sample;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  const choices = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(choices)) {
    const choice = choices.find((item) => record(item) && item.type !== "null");
    if (choice) return example(api, choice, name, branch);
  }
  if (schema.type === "array") return [example(api, schema.items, name, branch)];
  if (schema.type === "object" || schema.properties) {
    const fields = entries(schema.properties).filter(([, field]) => resolveRef(api.document, field).readOnly !== true);
    const required = fields.filter(([key]) => Array.isArray(schema.required) && schema.required.includes(key));
    // Updates often accept any subset but reject an empty object.
    return Object.fromEntries(
      (required.length ? required : fields.slice(0, 1)).map(([key, field]) => [key, example(api, field, key, branch)]),
    );
  }
  if (schema.type === "boolean") return true;
  if (schema.type === "number" || schema.type === "integer") {
    if (typeof schema.minimum === "number") return schema.minimum;
    if (typeof schema.exclusiveMinimum === "number") return schema.exclusiveMinimum + 1;
    return 1;
  }
  if (schema.format === "date") return "2026-01-01";
  if (schema.format === "date-time") return "2026-01-01T00:00:00Z";
  if (schema.format === "email") return "user@example.com";
  if (schema.format === "uri" || schema.format === "url") return origin;
  if (schema.pattern === "^[0-9A-Za-z]{6}$") return "Abc123";
  return `Example ${name}`;
}

export function requestExamples(api: Api, op: ApiOperation) {
  const bearer = op.security.state === "required" && op.security.schemes.includes("bearerAuth");
  const parameters = op.parameters.map((param) => resolveRef(api.document, param));
  const path = op.effectivePath.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const parameter = parameters.find((param) => param.in === "path" && param.name === key);
    return encodeURIComponent(String(parameter?.example ?? example(api, parameter?.schema, key)));
  });
  const url = new URL(origin + path);
  const headers: [string, string][] = [];
  for (const param of parameters) {
    if (param.required !== true || (param.in !== "query" && param.in !== "header")) continue;
    const name = text(param.name);
    const value = String(param.example ?? example(api, param.schema, name));
    if (param.in === "query") url.searchParams.append(name, value);
    else headers.push([name, value]);
  }
  const curl = [`curl --request ${op.method} ${shell(url.href)}`];
  const setup: string[] = [];
  const options = [`method: ${JSON.stringify(op.method)}`];
  if (bearer) {
    setup.push("const token = process.env.CLOUD_TOKEN;", 'if (!token) throw new Error("Set CLOUD_TOKEN");');
    curl.push('--header "Authorization: Bearer ${CLOUD_TOKEN:?Set CLOUD_TOKEN}"');
  }
  const request = resolveRef(api.document, op.requestBody);
  const [mime, media] = entries(request.content)[0] ?? [];
  const schema = resolveRef(api.document, record(media) ? media.schema : undefined);
  const file = `await openAsBlob(${JSON.stringify(fileName)})`;
  let usesFile = false;
  if (mime && mime !== "multipart/form-data") headers.push(["Content-Type", mime]);
  const tsHeaders = headers.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  if (bearer) tsHeaders.unshift('Authorization: "Bearer " + token');
  if (tsHeaders.length) options.push(`headers: {\n    ${tsHeaders.join(",\n    ")},\n  }`);
  for (const [key, value] of headers) curl.push(`--header ${shell(`${key}: ${value}`)}`);
  if (mime === "application/json") {
    const data = (record(media) ? media.example : undefined) ?? example(api, schema, "body");
    const json = JSON.stringify(data, null, 2);
    options.push(`body: JSON.stringify(${json.replaceAll("\n", "\n  ")})`);
    curl.push(`--data-raw ${shell(json)}`);
  } else if (mime === "multipart/form-data") {
    setup.push("const form = new FormData();");
    for (const [name, field] of entries(schema.properties)) {
      if (!Array.isArray(schema.required) || !schema.required.includes(name)) continue;
      const item = resolveRef(api.document, field);
      const binary = item.format === "binary" || resolveRef(api.document, item.items).format === "binary";
      usesFile ||= binary;
      const value = binary ? fileName : String(example(api, item, name));
      setup.push(`form.append(${JSON.stringify(name)}, ${binary ? file : JSON.stringify(value)});`);
      curl.push(binary ? `--form ${shell(`${name}=@${value}`)}` : `--form-string ${shell(`${name}=${value}`)}`);
    }
    options.push("body: form");
  } else if (mime) {
    usesFile = true;
    options.push(`body: ${file}`);
    curl.push(`--data-binary ${shell("@" + fileName)}`);
  }
  const success = entries(op.responses).find(([status]) => status.startsWith("2"));
  const response = resolveRef(api.document, success?.[1]);
  const json = entries(response.content).some(([kind]) => kind === "application/json");
  const ts = [
    ...(usesFile ? ['import { openAsBlob } from "node:fs";', ""] : []),
    ...setup,
    `const response = await fetch(${JSON.stringify(url.href)}, {`,
    `  ${options.join(",\n  ")},`,
    "});",
    "if (!response.ok) throw new Error(String(response.status));",
    ...(json ? ["const data = await response.json();", "console.log(data);"] : []),
  ];
  return { ts: ts.join("\n"), curl: curl.join(" \\\n  "), bearer };
}
