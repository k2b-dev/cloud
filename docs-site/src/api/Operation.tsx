import { highlight } from "@k2b/stdlib";
import { For, Show } from "solid-js";
import { type Api, type ApiOperation, entries, record, resolveRef, text } from "./catalog";
import { requestExamples } from "./examples";

function typeName(schema: Record<string, unknown>): string {
  const type = Array.isArray(schema.type) ? schema.type.join(" | ") : text(schema.type);
  if (type === "array" && record(schema.items)) return `${typeName(schema.items)}[]`;
  return text(schema.$ref).split("/").pop() || type || (schema.properties ? "object" : schema.oneOf || schema.anyOf ? "union" : "any");
}

const constraints = [
  "const",
  "default",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "pattern",
  "example",
];

function lengthHint(schema: Record<string, unknown>) {
  const { minLength: min, maxLength: max } = schema;
  if (typeof min === "number" && typeof max === "number") return `${min === max ? min : `${min}–${max}`} characters`;
  if (typeof min === "number") return `At least ${min} characters`;
  if (typeof max === "number") return `Up to ${max} characters`;
  return "";
}

// Show one level at a time. Cycle detection follows this branch only, so siblings can share a type.
function Field(props: { api: Api; schema: unknown; name: string; required?: boolean; note?: string; ancestors?: string[] }) {
  const ref = record(props.schema) ? text(props.schema.$ref) : "";
  const ancestors = props.ancestors ?? [];
  const repeated = ref && ancestors.includes(ref);
  const schema = resolveRef(props.api.document, props.schema);
  const children = entries(schema.properties);
  if (record(schema.items)) children.push(["items", schema.items]);
  if (record(schema.additionalProperties)) children.push(["[key]", schema.additionalProperties]);
  for (const group of ["oneOf", "anyOf", "allOf"]) {
    const options = schema[group];
    if (Array.isArray(options)) options.forEach((value, i) => children.push([`${group} · ${i + 1}`, value]));
  }
  const note = props.note || text(schema.description);
  const length = lengthHint(schema);
  return (
    <li>
      <div class="api-field">
        <code>{props.name}</code>
        <span>
          {typeName(schema)}
          {schema.format ? ` · ${text(schema.format)}` : ""}
          {schema.nullable ? " | null" : ""}
        </span>
        {props.required && <strong>Required</strong>}
      </div>
      <div class="api-field-note">
        {note && <span>{note}</span>}
        <div class="api-constraints">
          {length && <span>{length}</span>}
          <For each={constraints.filter((key) => Object.hasOwn(schema, key))}>
            {(key) => (
              <span>
                {key} <code>{JSON.stringify(schema[key])}</code>
              </span>
            )}
          </For>
        </div>
        {Array.isArray(schema.enum) && (
          <div class="api-values">
            <For each={schema.enum}>{(value) => <code>{typeof value === "string" ? value : JSON.stringify(value)}</code>}</For>
          </div>
        )}
      </div>
      <Show when={children.length && !repeated}>
        <details>
          <summary>Show fields ({children.length})</summary>
          <ul class="api-fields">
            <For each={children}>
              {([key, value]) => (
                <Field
                  api={props.api}
                  name={key}
                  schema={value}
                  required={Array.isArray(schema.required) && schema.required.includes(key)}
                  ancestors={ref ? [...ancestors, ref] : ancestors}
                />
              )}
            </For>
          </ul>
        </details>
      </Show>
      {repeated && <code>{ref}</code>}
    </li>
  );
}

function Content(props: { api: Api; value: Record<string, unknown> }) {
  const { value } = props;
  return (
    <>
      <For each={entries(value.content)}>
        {([mime, media]) => {
          const schema = resolveRef(props.api.document, record(media) ? media.schema : undefined);
          const fields = entries(schema.properties);
          return (
            <>
              <div class="api-media">
                <code>{mime}</code>
                {value.required === true && <strong>Required</strong>}
              </div>
              <ul class="api-fields">
                <For each={fields} fallback={<Field api={props.api} name="Body" schema={schema} />}>
                  {([name, field]) => (
                    <Field
                      api={props.api}
                      name={name}
                      schema={field}
                      required={Array.isArray(schema.required) && schema.required.includes(name)}
                    />
                  )}
                </For>
              </ul>
            </>
          );
        }}
      </For>
    </>
  );
}

export function HeadingLink(props: { id: string; label: string }) {
  return (
    <button class="heading-copy" type="button" data-copy-heading={props.id} aria-label={`Copy link to ${props.label}`}>
      <i class="ti ti-link" aria-hidden="true" />
    </button>
  );
}

function SectionTitle(props: { id: string; title: string }) {
  return (
    <h3 id={props.id} class="heading-anchor">
      {props.title}
      <HeadingLink id={props.id} label={props.title} />
    </h3>
  );
}

function CodeExamples(props: { api: Api; op: ApiOperation }) {
  const snippets = requestExamples(props.api, props.op);
  return (
    <div class="api-code">
      <p>
        Replace <code>cloud.example</code> and the example values.
        {snippets.bearer && (
          <>
            {" "}
            Set <code>CLOUD_TOKEN</code> in your environment.
          </>
        )}
      </p>
      <For each={["ts", "curl"] as const}>
        {(language) => {
          const label = language === "ts" ? "TypeScript" : "cURL";
          const format = language === "ts" ? highlight.presets.code : highlight.presets.shell;
          return (
            <div class="api-sample" data-language={language}>
              <button type="button" class="api-copy" aria-label={`Copy ${label}`} title={`Copy ${label}`}>
                <i class="ti ti-copy" aria-hidden="true" />
              </button>
              <pre role="region" tabindex="0" aria-label={`${label} example`}>
                <code innerHTML={format(snippets[language])} />
              </pre>
            </div>
          );
        }}
      </For>
    </div>
  );
}

export function Operation(props: { api: Api; op: ApiOperation }) {
  const { api, op } = props;
  const auth = op.security;
  const request = resolveRef(api.document, op.requestBody);
  const parameters = op.parameters.map((item) => resolveRef(api.document, item));
  return (
    <>
      <h2 id="operation" class="heading-anchor">
        {op.summary || op.operationId || op.effectivePath}
        <HeadingLink id="operation" label="operation" />
      </h2>
      {op.description && <p>{op.description}</p>}
      <div class="api-route">
        <span data-method={op.method}>{op.method}</span>
        <code>{op.effectivePath}</code>
        <button type="button" class="api-copy" aria-label="Copy path" title="Copy path">
          <i class="ti ti-copy" aria-hidden="true" />
        </button>
      </div>
      <div class="api-tabs" role="radiogroup" aria-label="Operation view">
        <label>
          <input class="sr-only" type="radio" name="api-view" value="reference" checked />
          Reference
        </label>
        <label>
          <input class="sr-only" type="radio" name="api-view" value="ts" />
          TypeScript
        </label>
        <label>
          <input class="sr-only" type="radio" name="api-view" value="curl" />
          cURL
        </label>
      </div>
      <CodeExamples api={api} op={op} />
      <div class="api-reference">
        <dl class="api-meta">
          {op.operationId && (
            <>
              <dt>Operation ID</dt>
              <dd>
                <code>{op.operationId}</code>
              </dd>
            </>
          )}
          <dt>
            <i class="ti ti-lock" aria-hidden="true" /> <span class="sr-only">Security</span>
          </dt>
          <dd>
            {auth.state === "required"
              ? auth.schemes
                  .map((key) => (key === "cookieAuth" ? "Session cookie" : key === "bearerAuth" ? "Bearer token" : key))
                  .join(" · ")
              : auth.state === "public"
                ? "Public"
                : "Not declared in OpenAPI"}
          </dd>
        </dl>
        <Show when={parameters.length}>
          <SectionTitle id="parameters" title="Parameters" />
          <ul class="api-fields">
            <For each={parameters}>
              {(parameter) => (
                <Field
                  api={api}
                  name={`${text(parameter.name)} · ${text(parameter.in)}`}
                  schema={parameter.schema}
                  required={parameter.required === true}
                  note={text(parameter.description)}
                />
              )}
            </For>
          </ul>
        </Show>
        {op.requestBody != null && (
          <section class="api-request">
            <SectionTitle id="request-body" title="Request body" />
            {text(request.description) && <p>{text(request.description)}</p>}
            <Content api={api} value={request} />
          </section>
        )}
        <Show when={entries(op.responses).length}>
          <SectionTitle id="responses" title="Responses" />
          <For each={entries(op.responses)}>
            {([status, value]) => {
              const response = resolveRef(api.document, value);
              const label = (
                <>
                  <code data-status={status}>{status}</code>
                  <span>{text(response.description)}</span>
                </>
              );
              return entries(response.content).length ? (
                <details class="api-response">
                  <summary>{label}</summary>
                  <Content api={api} value={response} />
                </details>
              ) : (
                <div class="api-response">{label}</div>
              );
            }}
          </For>
        </Show>
        <details class="api-response api-source">
          <summary>
            <i class="ti ti-braces" aria-hidden="true" /> OpenAPI source
          </summary>
          <pre>
            <code>{JSON.stringify(op.operation, null, 2)}</code>
          </pre>
        </details>
      </div>
      <a class="api-download" href={api.download} download={`${api.id}.json`}>
        <i class="ti ti-download" aria-hidden="true" /> {api.name} OpenAPI JSON
      </a>
    </>
  );
}
