/** The generated module has no package, network, database, credential or environment imports. */
export const codeSdkRuntime = (hasEvents: boolean): string => String.raw`
class CodeError extends Error {
  constructor(code, status = 400, message = code, details = null) {
    super(message);
    this.name = "CodeError";
    this.code = code.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    this.status = status;
    this.details = details;
  }
}
async function invoke(operation, input, body) {
  try { return await bridge.call(operation, input, body); }
  catch (error) {
    if (error instanceof CodeError) throw error;
    const code = typeof error?.code === "string" ? error.code : "code_bridge_unavailable";
    throw new CodeError(code, error?.status ?? 503, manifest.databaseMessages[code] ?? error?.message ?? "The Code call failed.", error?.details ?? (error?.origin ? { origin: error.origin } : null));
  }
}
const db = Object.freeze({
  query: (sql, params = []) => invoke("db.query", { sql, params }),
  exec: (sql, params = []) => invoke("db.exec", { sql, params }),
  batch: statements => invoke("db.batch", { statements: statements.map(({ sql, params = [] }) => ({ sql, params })) }),
});
// Reads never issue a schema write: bridge Actions are automatic-retry boundaries.
async function kvExists() {
  return (await db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='code_kv'")).length !== 0;
}
let kvReady;
function prepareKv() {
  return kvReady ??= db.exec("CREATE TABLE IF NOT EXISTS code_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    .catch(error => { kvReady = undefined; throw error; });
}
function kvKey(key, prefix = false) {
  if (typeof key !== "string" || (!prefix && key.length === 0) || key.length > manifest.kvLimits.keyLength)
    throw new CodeError("code_kv_key", 400, "Use a nonempty key of at most " + manifest.kvLimits.keyLength + " UTF-16 code units (a list prefix may be empty).");
}
function kvJson(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return;
  if (typeof value !== "object" || ancestors.has(value)) throw new Error("Not JSON");
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) throw new Error("Not plain JSON");
  ancestors.add(value);
  for (const entry of Array.isArray(value) ? value : Object.values(value)) kvJson(entry, ancestors);
  ancestors.delete(value);
}
const kv = Object.freeze({
  async get(key) {
    kvKey(key);
    if (!await kvExists()) return undefined;
    const rows = await db.query("SELECT value FROM code_kv WHERE key = ?", [key]);
    if (!rows.length) return undefined;
    try { return JSON.parse(rows[0].value); }
    catch { throw new CodeError("code_kv_value", 400, "The stored kv value is not valid JSON. Repair or delete it."); }
  },
  async set(key, value) {
    kvKey(key);
    let json;
    try {
      kvJson(value);
      json = JSON.stringify(value);
    } catch { throw new CodeError("code_kv_value", 400, "Use plain JSON values without cycles, undefined, non-finite numbers or class instances."); }
    if (new TextEncoder().encode(json).byteLength > manifest.kvLimits.valueBytes)
      throw new CodeError("code_kv_value", 400, "The JSON kv value exceeds " + manifest.kvLimits.valueBytes + " UTF-8 bytes.");
    await prepareKv();
    await db.exec("INSERT INTO code_kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, json]);
  },
  async delete(key) {
    kvKey(key);
    if (!await kvExists()) return;
    await db.exec("DELETE FROM code_kv WHERE key = ?", [key]);
  },
  async list(prefix = "", options = {}) {
    kvKey(prefix, true);
    const limit = options?.limit === undefined ? manifest.kvLimits.listLimit : options.limit;
    if (!options || typeof options !== "object" || Array.isArray(options) ||
        !Number.isInteger(limit) || limit < 1 || limit > manifest.kvLimits.listLimit)
      throw new CodeError("code_kv_limit", 400, "Use a kv list limit from 1 to " + manifest.kvLimits.listLimit + ".");
    const after = options.after;
    if (after !== undefined) kvKey(after);
    if (!await kvExists()) return [];
    // 0xFF sorts after every valid UTF-8 suffix, including U+10FFFF.
    const rows = await db.query("SELECT key FROM code_kv WHERE key >= max(?1, ?2) AND key <> ?2" +
      " AND key < ?1 || CAST(x'FF' AS TEXT) AND instr(key, ?1) = 1 ORDER BY key COLLATE BINARY LIMIT ?3",
      [prefix, after ?? "", limit]);
    return rows.map(row => row.key);
  },
});
// The loader binds the run-local output object, never a second bridge or credential.
const logger = Object.freeze(Object.fromEntries(["info", "warn", "error", "step"].map(method => [method, (...args) => {
  if (!bridge?.logger) throw new CodeError("code_sdk_bridge_unbound");
  return bridge.logger[method](...args);
}])));
// Files in pieces: one step of the run is on its way at a time, and a source continues only after its answer.
let fileTurn = Promise.resolve();
const fileStep = (step, body) => {
  const answer = fileTurn.then(() => invoke(CODE_FILE_PIECES_OPERATION, step, body));
  fileTurn = answer.catch(() => {});
  return answer;
};
async function* textPieces(source, refuse) {
  let number = 0;
  for await (const piece of source) {
    number++;
    if (typeof piece !== "string") throw refuse("piece", number);
    yield piece;
  }
}
async function* csvPieces(source, { columns, delimiter, bom }, decimal, refuse) {
  // Rows cross the bridge as JSON in sheet.toCsv; the same step here keeps dates, undefined and NaN alike. A row that
  // JSON would not change is used as it is, because a copy of every row costs more memory than the file.
  const simple = cell => cell === null || typeof cell === "string" || typeof cell === "boolean" || Number.isFinite(cell);
  const plain = (row, number) => {
    const prototype = row && typeof row === "object" ? Object.getPrototypeOf(row) : undefined;
    if ((prototype === Object.prototype || prototype === null) && typeof row.toJSON !== "function" && Object.values(row).every(simple)) return row;
    let value;
    try { value = JSON.parse(JSON.stringify(row)); } catch {}
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some(cell => cell !== null && typeof cell === "object"))
      throw refuse("row", number);
    return value;
  };
  if (columns !== undefined && (!Array.isArray(columns) || columns.some(name => typeof name !== "string"))) throw refuse("columns");
  let names = columns && [...new Set(columns)];
  if (!names && Array.isArray(source)) {
    const all = new Set();
    source.forEach((row, index) => { for (const name of Object.keys(plain(row, index + 1))) all.add(name); });
    names = [...all];
  }
  let writer, known;
  const begin = list => {
    known = new Set(list);
    writer = csvWriter({ columns: list, delimiter, bom }, decimal);
    return writer.header;
  };
  // Rows leave together, because a step per row costs many times the memory of its text.
  let text = names ? begin(names) : "", number = 0;
  for await (const entry of source) {
    const row = plain(entry, ++number);
    const own = Object.keys(row);
    if (!writer) text = begin(own);
    if (own.some(name => !known.has(name))) throw refuse("column", number);
    text += writer.row(row);
    if (text.length >= 16384) { yield text; text = ""; }
  }
  yield writer ? text : begin([]);
}
async function writeFile(capability, field, { [field]: given, columns, ...input }) {
  const file = await fileStep({ op: "open", capability, input });
  const refuse = (reason, number) => new CodeError("code_file_pieces_invalid", 400, file.messages[reason].replace("{number}", String(number)));
  try {
    const source = field === "pieces" && typeof given === "string" ? [given] : given;
    if (!source || typeof source !== "object" || (typeof source[Symbol.asyncIterator] !== "function" && typeof source[Symbol.iterator] !== "function"))
      throw refuse("source");
    // Whole parts of the file leave as one stream each. The part is free again after its answer, so it is used for the
    // whole file, and every text goes straight into it.
    const part = new Uint8Array(CODE_FILE_STREAM_CHUNKS * manifest.fileChunkBytes), encoder = new TextEncoder();
    let pieces = 0, bytes = 0, used = 0, half = "";
    const send = async () => {
      const content = part.subarray(0, used);
      const body = new ReadableStream({ pull(controller) { controller.enqueue(content); controller.close(); } }, { highWaterMark: 0 });
      ({ pieces } = await fileStep({ op: "stream", id: file.id, piece: pieces }, body));
      bytes += used; used = 0;
    };
    const write = async text => {
      for (let start = 0; start < text.length;) {
        const { read, written } = encoder.encodeInto(start ? text.slice(start) : text, part.subarray(used));
        start += read; used += written;
        // A character is never divided: a part may end up to three bytes early.
        if (start < text.length || used === part.length) await send();
      }
    };
    for await (const piece of field === "rows" ? csvPieces(source, { ...input, columns }, file.decimal, refuse) : textPieces(source, refuse)) {
      // The two halves of a character may lie in two texts: the first one waits for the second.
      const text = half + piece;
      half = /[\uD800-\uDBFF]$/.test(text) ? text.at(-1) : "";
      await write(half ? text.slice(0, -1) : text);
    }
    await write(half);
    if (used) await send();
    const { ticket } = await fileStep({ op: "finish", id: file.id, pieces, bytes });
    return await invoke(capability, { call: { capability, target: null, refs: {}, input: { ...input, [field]: ticket } }, metadata: {} });
  } catch (error) {
    await fileStep({ op: "abort", id: file.id }).catch(() => {});
    throw error;
  }
}
const handles = new WeakMap();
const aiTools = new WeakMap();
let bridge;
const schedules = [];
const routes = [];
const middleware = [];
const routeResponses = new WeakMap();
const diagnostics = [];
const node = () => Object.create(null);
function setPath(root, path, value) {
  for (const key of path.slice(0, -1)) {
    let child = Object.hasOwn(root, key) ? root[key] : undefined;
    if (!child || (typeof child !== "object" && typeof child !== "function")) {
      child = node();
      Object.defineProperty(root, key, { value: child, enumerable: true, writable: true, configurable: true });
    }
    root = child;
  }
  const key = path[path.length - 1];
  const previous = root[key];
  if (previous && (typeof previous === "object" || typeof previous === "function")) Object.defineProperties(value, Object.getOwnPropertyDescriptors(previous));
  Object.defineProperty(root, key, { value, enumerable: true, writable: true, configurable: true });
}
function coordinate(handle, type) {
  const ref = handles.get(handle);
  if (!ref || ref.type !== type) throw new CodeError("code_sdk_invalid_handle");
  return { type: ref.type, id: ref.id };
}
function handle(appId, type, id) {
  if (typeof id !== "string" || id.length === 0 || id.length > RESOURCE_ID_MAX) throw new CodeError("code_sdk_invalid_id");
  const result = node();
  const ref = Object.freeze({ type: type ?? "cloud.app", id });
  handles.set(result, ref);
  Object.defineProperties(result, { type: { value: ref.type, enumerable: true }, id: { value: ref.id, enumerable: true } });
  for (const op of manifest.operations.filter(op => op.appId === appId && op.target === type)) {
    const piecesField = manifest.filePieces[op.capability];
    const method = async (args = {}) => {
      if (!bridge) throw new CodeError("code_sdk_bridge_unbound");
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new CodeError("code_sdk_invalid_input");
      const input = { ...args };
      if (piecesField) return writeFile(op.capability, piecesField, input);
      if (op.capability === "core.ai.decide") {
        if (!Object.hasOwn(input, "state") && Object.hasOwn(input, "input")) input.state = input.input;
        delete input.input;
        if (input.questions && typeof input.questions === "object" && !Array.isArray(input.questions))
          input.questions = Object.fromEntries(Object.entries(input.questions).map(([key, value]) =>
            [key, value?.type === "boolean" ? { ...value, type: "noul" } : value]));
      }
      if (op.capability === "core.ai.generate" || op.capability === "core.ai.decide") {
        if (input.tools !== undefined) {
          if (!Array.isArray(input.tools)) throw new CodeError("code_ai_tool_invalid");
          input.tools = input.tools.map(tool => {
            const binding = aiTools.get(tool);
            if (!binding) throw new CodeError("code_ai_tool_invalid");
            return binding;
          });
        }
      }
      const refs = {};
      for (const [field, refType] of Object.entries(op.refs)) {
        refs[field] = coordinate(input[field], refType);
        delete input[field];
      }
      const metadata = {};
      if (op.kind === "action") {
        const key = input.idempotencyKey;
        if (op.idempotency === "required" && (typeof key !== "string" || key.trim().length === 0)) throw new CodeError("code_sdk_idempotency_required");
        if (op.idempotency === "none" && key !== undefined) throw new CodeError("code_sdk_idempotency_not_allowed");
        if (key !== undefined && (typeof key !== "string" || key.trim().length > 200 || !/^[\x21-\x7e]+$/.test(key.trim()))) throw new CodeError("code_sdk_invalid_idempotency_key");
        if (key !== undefined) metadata.idempotencyKey = key.trim();
        delete input.idempotencyKey;
      }
      const call = { capability: op.capability, target: type === null ? null : coordinate(result, type), refs, input };
      const response = await invoke(op.capability, { call, metadata });
      if (op.capability === "core.ai.decide" && response?.data?.answers)
        return { ...response, data: { ...response.data, answers: Object.fromEntries(Object.entries(response.data.answers).map(([key, answer]) =>
          [key, answer.type === "noul" ? { ...answer, confidence: answer.probability } : answer])) } };
      return response;
    };
    if (Object.keys(op.refs).length === 0 && !piecesField) aiTools.set(method, Object.freeze({ capability: op.capability,
      target: type === null ? null : Object.freeze(coordinate(result, type)) }));
    setPath(result, op.methodPath, method);
  }
  return result;
}
const namespaces = node();
for (const spec of manifest.handles.filter(value => value.type === null))
  namespaces[spec.exportName] = handle(spec.appId, null, spec.appId);
for (const spec of manifest.handles.filter(value => value.type !== null)) {
  setPath(namespaces[spec.exportName], spec.factoryPath, (...args) => {
    if (args.length !== 1) throw new CodeError("code_sdk_invalid_id");
    return Object.freeze(handle(spec.appId, spec.type, args[0]));
  });
}
for (const app of manifest.apps) Object.freeze(namespaces[app.exportName]);
let owner;
if (manifest.owner) {
  const value = manifest.owner;
  owner = Object.freeze(value.kind === "app" ? handle(value.appId, null, value.appId)
    : handle(value.ref.type.slice(0, value.ref.type.indexOf(".")), value.ref.type, value.ref.id));
}
const chat = manifest.mode === "personal" && manifest.operations.some(op => op.capability === "core.ai.chat.send")
  ? Object.freeze(handle("core", "core.ai.chat", CODE_BOUND_CHAT_ID)) : undefined;
const app = node();
app.use = (...args) => {
  const [path, handler] = args.length === 1 ? ["/", args[0]] : args;
  if (args.length < 1 || args.length > 2 || typeof path !== "string" ||
      !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?)?$/.test(path) || path.length > 200 || typeof handler !== "function")
    throw new CodeError("code_sdk_invalid_middleware");
  middleware.push({ path: path === "/" ? "/" : path.replace(/\/$/, ""), handler });
  return app;
};
function displayTitle(value, error) {
  if (value === undefined) return;
  if (typeof value !== "string" || !value.trim() || value.trim().length > 200 || /[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.trim())) throw new CodeError(error);
  return value.trim();
}
app.schedule = (...args) => {
  const [when, fn] = args;
  const object = when && typeof when === "object" && !Array.isArray(when);
  const once = object && "at" in when;
  const recurring = object && !once;
  if (args.length !== 2 || !object || typeof fn !== "function") throw new CodeError("code_sdk_invalid_schedule");
  if (once) {
    if (Object.keys(when).some(key => !["at", "timeZone", "name", "title"].includes(key)) || typeof when.at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(when.at) || !Number.isFinite(Date.parse(when.at))) throw new CodeError("code_sdk_invalid_schedule");
    const date = when.at.slice(0, 10);
    if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date || Number(when.at.slice(11, 13)) > 23) throw new CodeError("code_sdk_invalid_schedule");
  }
  if (recurring) {
    if (Object.keys(when).some(key => !["cron", "timeZone", "name", "title"].includes(key)) || typeof when.cron !== "string" || !when.cron.trim()) throw new CodeError("code_sdk_invalid_schedule");
  }
  if (when.timeZone !== undefined) {
    if (typeof when.timeZone !== "string" || !when.timeZone) throw new CodeError("code_sdk_invalid_schedule");
    try { new Intl.DateTimeFormat("en", { timeZone: when.timeZone }); } catch { throw new CodeError("code_sdk_invalid_schedule"); }
  }
  const timing = { ...(once ? { cron: null, at: when.at } : { cron: when.cron }), ...(when.timeZone === undefined ? {} : { timeZone: when.timeZone }) };
  const name = when.name;
  if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) throw new CodeError("code_sdk_invalid_schedule_name");
  const entrypoint = name;
  if (schedules.some(value => value.entrypoint === entrypoint)) throw new CodeError("code_sdk_duplicate_schedule_name");
  const title = displayTitle(when.title, "code_sdk_invalid_schedule_title");
  schedules.push({ kind: "schedule", entrypoint, ...timing, ...(title === undefined ? {} : { title }), handler: fn });
  return app;
};
${
  hasEvents
    ? String.raw`app.on = (...args) => {
  const explicit = typeof args[0] !== "string";
  const eventType = args[explicit ? 1 : 0];
  const fn = args.at(-1);
  const options = args.length === (explicit ? 4 : 3) ? args[explicit ? 2 : 1] : undefined;
  const title = options?.title;
  if (options !== undefined && (!options || typeof options !== "object" || Object.keys(options).some(key => key !== "title") ||
      typeof title !== "string" || !title.trim() || title.trim().length > 200 || /[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title)))
    throw new CodeError("code_static_title");
  const place = explicit ? handles.get(args[0]) : manifest.owner?.kind === "resource" ? manifest.owner.ref : undefined;
  const spec = manifest.events.find(event => event.type === eventType);
  if (!(explicit ? [3, 4] : [2, 3]).includes(args.length) || typeof fn !== "function" || !spec || !place || spec.place !== place.type)
    throw new CodeError("code_event_owner");
  const own = manifest.owner?.kind === "resource" && place.type === manifest.owner.ref.type && place.id === manifest.owner.ref.id;
  const entrypoint = "event:" + eventType + "@" + spec.version + (own ? "" : ":place:" + schedules.filter(value => value.kind === "event").length);
  if (schedules.some(value => value.kind === "event" && value.event.type === eventType &&
      value.event.version === spec.version && value.event.place.type === place.type && value.event.place.id === place.id))
    throw new CodeError("code_duplicate_on");
  schedules.push({ kind: "event", entrypoint, cron: null, ...(title === undefined ? {} : { title: title.trim() }), event: { type: eventType, version: spec.version, place: { type: place.type, id: place.id } }, handler: fn });
  return app;
};`
    : `app.on = () => { throw new CodeError("code_event_owner"); };`
}
for (const method of ["get", "post", "put", "delete", "all"]) app[method] = (path, second, third) => {
  const [handler, options] = typeof second === "function" ? [second, third] : [third, second];
  if (typeof path !== "string" || typeof handler !== "function") throw new CodeError("code_sdk_invalid_route");
  const title = displayTitle(options?.title, "code_sdk_invalid_route_title");
  const route = { method: method.toUpperCase(), path, public: options?.public === true, ...(options?.layout === "plain" ? { layout: "plain" } : {}),
    ...(options?.audience === "owner-data" ? { audience: "owner-data" } : {}) };
  const entrypoint = "route:" + route.method + ":" + path;
  if (routes.some(value => value.entrypoint === entrypoint)) throw new CodeError("code_sdk_duplicate_route");
  routes.push({ entrypoint, route, title, handler, middleware: [...middleware] });
  return app;
};
Object.freeze(app);
const secrets = new Proxy(node(), {
  get(_target, name) {
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) throw new CodeError("code_sdk_invalid_secret_name");
    return "[secret:" + name + "]";
  },
  set() { throw new CodeError("code_sdk_readonly_secrets"); },
});
const http = Object.freeze({
  allow(_origins) {},
  async fetch(url, options = {}) {
    if (!bridge) throw new CodeError("code_sdk_bridge_unbound");
    if (typeof url !== "string" || !options || typeof options !== "object" || Array.isArray(options)) throw new CodeError("code_sdk_invalid_input");
    const result = await invoke("http.fetch", { method: "GET", headers: {}, ...options, url });
    const text = async () => new TextDecoder().decode(Uint8Array.from(atob(result.body), char => char.charCodeAt(0)));
    return Object.freeze({ status: result.status, headers: result.headers, bodyBase64: result.body,
      text, json: async () => JSON.parse(await text()) });
  },
});
// A page is HTML that only the html tag makes; Cloud shows it in a sandboxed frame. A plain string never becomes a page.
const htmlValues = new WeakSet();
const htmlEscapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "\x60": "&#96;" };
const htmlValue = (text, status = 200) => { const value = Object.freeze({ text, status }); htmlValues.add(value); return value; };
const htmlPart = value => {
  if (value === null || value === undefined || value === false) return "";
  if (htmlValues.has(value)) return value.text;
  if (Array.isArray(value)) return value.map(htmlPart).join("");
  if (typeof value === "string") return value.replace(/[&<>"'\x60]/g, char => htmlEscapes[char]);
  if (typeof value === "number" || typeof value === "bigint" || value === true) return String(value);
  throw new CodeError("code_html_value", 500, "A page value is text, a number, html or a list of them. Format objects and dates first, and await promises.");
};
function html(strings, ...values) {
  if (!Array.isArray(strings) || !Array.isArray(strings.raw)) throw new CodeError("code_html_tag", 500, "Use html as a tag in front of a template literal.");
  let text = strings[0] ?? strings.raw[0];
  for (let index = 0; index < values.length; index++) text += htmlPart(values[index]) + (strings[index + 1] ?? strings.raw[index + 1]);
  return htmlValue(text);
}
const raw = text => {
  if (typeof text !== "string") throw new CodeError("code_html_value", 500, "raw() takes text.");
  return htmlValue(text);
};
// JSON that stays data inside <script> and in text: no "<", ">", "&" or line separator can end the element.
const inlineJson = value => {
  const text = JSON.stringify(value);
  if (text === undefined) throw new CodeError("code_html_value", 500, "inlineJson() takes a JSON value.");
  return htmlValue(text.replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029"));
};
// One transport chunk, independent of file size. Pulling the next chunk advances the source.
function fileStream(body) {
  const encoder = new TextEncoder();
  const reader = body instanceof ReadableStream ? body.getReader() : null;
  let released = false;
  const closeReader = async () => {
    if (!reader || released) return;
    released = true;
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  };
  const source = reader ? { async *[Symbol.asyncIterator]() {
    try { while (true) { const part = await reader.read(); if (part.done) return; yield part.value; } }
    finally { await closeReader(); }
  } } : body;
  const chunks = (async function* () {
    let buffer = new Uint8Array(manifest.fileChunkBytes), used = 0;
    for await (const value of source) {
      if (typeof value !== "string" && !(value instanceof Uint8Array))
        throw new CodeError("code_file_body", 500, "A file chunk must be text or a Uint8Array.");
      // Encode strings in bounded pieces, preserving surrogate pairs across piece boundaries.
      const parts = typeof value === "string" ? (function* () {
        for (let start = 0; start < value.length;) {
          let end = Math.min(start + 16384, value.length);
          if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
          yield encoder.encode(value.slice(start, end)); start = end;
        }
      })() : [value];
      for (const bytes of parts) for (let offset = 0; offset < bytes.length;) {
        const size = Math.min(buffer.length - used, bytes.length - offset);
        buffer.set(bytes.subarray(offset, offset + size), used); used += size; offset += size;
        if (used === buffer.length) { yield buffer; buffer = new Uint8Array(manifest.fileChunkBytes); used = 0; }
      }
    }
    if (used) yield buffer.subarray(0, used);
  })();
  return new ReadableStream({
    async pull(controller) {
      try { const part = await chunks.next(); if (part.done) controller.close(); else controller.enqueue(part.value); }
      catch (error) { controller.error(error); }
    },
    async cancel() { await closeReader(); await chunks.return(); },
  }, { highWaterMark: 0 });
}
const __codeSdk = Object.freeze({
  html, raw, inlineJson,
  namespaces, chat, owner, app, secrets, http, db, kv, logger, CodeError,
  bind(cloud) {
    if (bridge || !cloud || typeof cloud.call !== "function") throw new CodeError("code_sdk_invalid_bridge");
    bridge = cloud;
  },
  entries: () => [...schedules.map(({ kind, entrypoint, cron, at, timeZone, title, event }) => ({ kind, entrypoint, cron, ...(at === undefined ? {} : { at }), ...(timeZone === undefined ? {} : { timeZone }), ...(event === undefined ? {} : { event }), ...(title === undefined ? {} : { title }) })),
    ...routes.map(({ entrypoint, route, title }) => ({ kind: "route", entrypoint, route, cron: null, ...(title === undefined ? {} : { title }) }))],
  diagnostics: () => diagnostics.map(value => ({ ...value })),
  async run(entrypoint, input) {
    const registered = routes.find(value => value.entrypoint === entrypoint);
    if (registered) {
      const path = input.path.split("/").map(segment => decodeURIComponent(segment)).join("/");
      const raw = new Request("https://code.invalid" + input.path + input.query, {
        method: input.method, headers: { "Content-Type": input.contentType },
        ...(input.method === "GET" || input.method === "HEAD" ? {} : { body: input.body }),
      });
      const output = (value) => { const response = new Response(null); routeResponses.set(response, value); return response; };
      const status = (value) => { if (!Number.isInteger(value) || value < 200 || value > 599) throw new CodeError("code_invalid_response"); return value; };
      const variables = new Map();
      const c = {
        locale: input.locale ?? "en", timeZone: input.timeZone ?? "UTC",
        set: (key, value) => { variables.set(key, value); },
        get: key => variables.get(key),
        user: registered.route.public || !input.user ? null : {
          id: input.user.id, username: input.user.username, groupIds: [...input.user.groupIds], groupNames: [...input.user.groupNames], kind: input.user.kind,
          name: input.user.name,
        },
        req: { raw, path, ...(input.upload ? { upload: Object.freeze(input.upload) } : {}), method: raw.method, param: name => input.params[name] ?? "", query: name => new URL(raw.url).searchParams.get(name) ?? undefined,
          json: () => raw.json(), text: () => raw.text(), formData: () => raw.formData() },
        json: (value, code = 200) => output({ kind: "json", status: status(code), body: JSON.stringify(value) }),
        text: (value, code = 200) => output({ kind: "text", status: status(code), body: String(value) }),
        html: (page, code = 200) => {
          if (!htmlValues.has(page) || [204, 205].includes(code) || (code >= 300 && code < 400)) throw new CodeError("code_invalid_response");
          return htmlValue(page.text, status(code));
        },
        redirect: (location, code = 303) => output({ kind: "redirect", status: code, location }),
        file: (body, options = {}) => {
          const name = typeof options.name === "string" && options.name.trim() ? options.name.trim().slice(0, 200) : "download";
          const type = typeof options.type === "string" && options.type ? options.type.slice(0, 200) : "application/octet-stream";
          const bytes = body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : null;
          const source = bytes ? [bytes] : typeof body === "string" ? [body] : body;
          if (!source || !(source instanceof ReadableStream) && typeof source[Symbol.asyncIterator] !== "function" && typeof source[Symbol.iterator] !== "function")
            throw new CodeError("code_file_body", 500, "c.file takes text, bytes or a stream of text and bytes.");
          return output({ kind: "file", status: 200, name, type, body: fileStream(source) });
        },
      };
      const chain = registered.middleware.filter(value => value.path === "/" || path === value.path || path.startsWith(value.path + "/"));
      let last = -1;
      const dispatch = async index => {
        if (index <= last) throw new CodeError("code_middleware_next_called_twice");
        last = index;
        if (index === chain.length) return registered.handler(c);
        let following;
        let settled;
        let finished = false;
        const next = () => {
          if (finished || following) return Promise.reject(new CodeError("code_middleware_next_called_twice"));
          following = dispatch(index + 1);
          // Observe rejection immediately; the middleware may catch it or finish other work first.
          settled = following.catch(() => {});
          return following;
        };
        try {
          const response = await chain[index].handler(c, next);
          return response === undefined && following ? await following : response;
        } finally {
          finished = true;
          // Drain work already started by next(), preserving a middleware's own response or error.
          if (settled) await settled;
        }
      };
      const response = await dispatch(0);
      if (htmlValues.has(response)) {
        if (new TextEncoder().encode(response.text).byteLength > manifest.htmlBytes) throw new CodeError("code_page_limit");
        return { kind: "html", status: response.status, body: response.text };
      }
      const result = routeResponses.get(response);
      if (!result) throw new CodeError("code_invalid_response");
      return result;
    }
    const schedule = schedules.find(value => value.entrypoint === entrypoint);
    if (!schedule) throw new CodeError("code_sdk_missing_entrypoint");
    if (schedule.kind === "event") {
      if (!input || input.type !== schedule.event.type || input.version !== schedule.event.version ||
          input.place?.type !== schedule.event.place.type || input.place.id !== schedule.event.place.id || typeof input.id !== "string")
        throw new CodeError("code_event_input");
      return schedule.handler(input);
    }
    return schedule.handler(input);
  },
});
`;
