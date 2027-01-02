import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { AccountActionNoticeSchema, renderAccountActionNotice } from "../../shared/account-action-notice";
import { nestTemplateValues, templateProblem, templateProblemMessage } from "../../shared/template-placeholders";
import { renderLiquidTemplate } from "../../shared/template-rendering";
import { SETTINGS, validateSettingInput, validateSettingValue } from "./defaults";
import { fillTemplateSetting } from "./templates";

// Every template that Cloud has: the emails, the notice after a change of an account and the instructions of the AI.
const templates = SETTINGS.flatMap((def) => (def.kind === "template" ? [def] : []));
const ofKey = (key: string) => templates.find((def) => def.key === key)!;
const refusal = (key: string, value: string, locale = "en") => {
  const result = validateSettingInput(ofKey(key), value, locale);
  return result.ok ? null : result.error;
};

test("Cloud has these templates", () => {
  // A new one stops here once: its sender fills it through `renderTemplateSetting`, with exactly these names.
  expect(templates.map((def) => def.key).sort()).toEqual([
    "ai.global_instructions",
    "mail.account_expiry_reminder",
    "mail.account_request_denial",
    "mail.ipa_email_login_hint",
    "mail.magic_link_login",
    "mail.password_reset",
    "mail.user_welcome_freeipa",
    "mail.user_welcome_local",
    "user.action_notice",
  ]);
});

describe.each(templates.map((def) => def.key))("%s", (key) => {
  const def = ofKey(key);
  const allowed = def.templateVars!;

  test("the text that Cloud ships with can be saved, and knows every name it uses", () => {
    expect(refusal(key, String(def.default))).toBeNull();
    expect(templateProblem(String(def.default), allowed)).toBeNull();
  });

  test("a placeholder that it does not know is refused, and the message names it and the allowed ones", () => {
    for (const template of [`${def.default}{{ MAGIC_LNK }}`, `{% if ${allowed[0]} == "never" %}{{ MAGIC_LNK }}{% endif %}`]) {
      const en = refusal(key, template);
      expect(en).toStartWith("This template does not know {{ MAGIC_LNK }}. It knows: ");
      const de = refusal(key, template, "de");
      expect(de).toStartWith("Diese Vorlage kennt {{ MAGIC_LNK }} nicht. Sie kennt: ");
      for (const name of allowed) for (const message of [en, de]) expect(message).toContain(`{{ ${name} }}`);
    }
  });

  test("what can be saved can be filled, also with empty values", () => {
    const template = allowed.map((name) => `{{ ${name} }}{% if ${name} != blank %}{{ ${name} | upcase }}{% endif %}`).join(" ");
    expect(refusal(key, template)).toBeNull();
    for (const value of ["text", ""]) {
      const values = nestTemplateValues(Object.fromEntries(allowed.map((name) => [name, value])));
      expect(renderLiquidTemplate(template, values).trim().length > 0).toBe(value !== "");
    }
  });

  test("a stored template with an unknown placeholder stays readable", () => {
    // The notice has checked its names on reading since it exists, so such a stored notice counts as unreadable.
    expect(validateSettingValue(def, "{{ MAGIC_LNK }}").ok).toBe(key !== "user.action_notice");
  });
});

test("the notice after a change of an account declares exactly the names it is filled with", () => {
  expect([...ofKey("user.action_notice").templateVars!].sort()).toEqual(Object.keys(AccountActionNoticeSchema.shape).sort());
});

describe("templates that cannot be filled", () => {
  const key = "mail.password_reset";

  test("unknown filters, broken syntax and names inside other tags are refused", () => {
    expect(refusal(key, "{{ RESET_LINK | no_such_filter }}")).toContain("no_such_filter");
    expect(refusal(key, "{% if RESET_LINK %}open")).toStartWith("Cloud cannot read this template:");
    expect(refusal(key, "{% if RESET_LINK %}open", "de")).toStartWith("Cloud kann diese Vorlage nicht lesen:");
    expect(refusal(key, "{% assign link = RESET_LNK %}{{ link }}")).toContain("{{ RESET_LNK }}");
    expect(refusal(key, "{{ RESET_LINK | append: SUFIX }}")).toContain("{{ SUFIX }}");
  });

  test("names of its own and loops stay allowed", () => {
    expect(refusal(key, "{% assign link = RESET_LINK %}{{ link }}{% for i in (1..2) %}{{ i }}{% endfor %}")).toBeNull();
    // Older templates wrote their conditions in Mustache; Cloud still takes them over when they are saved.
    expect(refusal(key, "{{#CONTACT_EMAIL}}{{CONTACT_EMAIL}}{{/CONTACT_EMAIL}}")).toBeNull();
  });

  test("a placeholder stands for a text: its length and its characters are known, every other part is not", () => {
    for (const part of [".size", ".length", "[0]", ".0", '["0"]', ".0.size", "[0].size", "[i]", "[CONTACT_EMAIL]"]) {
      expect(refusal(key, `{% for i in (0..2) %}{{ APP_NAME${part} }}{% endfor %}`)).toBeNull();
    }
    for (const part of [".name", ".first", ".size.name", "[-1]", "['full name']", "['01']"]) {
      expect(refusal(key, `{{ APP_NAME${part} }}`)).toStartWith(`This template does not know {{ APP_NAME${part} }}. It knows: `);
    }
    expect(refusal(key, "{{ APP_NAMES }}")).toContain("{{ APP_NAMES }}");
    expect(refusal("ai.global_instructions", "{{ user.displayName }}{% assign part = 'uid' %}{{ user[part] }}")).toBeNull();
    expect(refusal("ai.global_instructions", "{{ user.displayNam }}")).toContain("{{ user.displayNam }}");
    expect(refusal("ai.global_instructions", "{{ user[appId] }}{{ user.size }}")).toBeNull();
    expect(refusal("ai.global_instructions", "{{ user.0 }}")).toContain("does not know {{ user.0 }}.");
    // The message shows a name as the person wrote it, also over several lines.
    expect(refusal(key, "<p>\n  {{ APP_NAME }}\n</p>{{ APP_NAME[ 'full name' ] }}")).toContain(
      "does not know {{ APP_NAME[ 'full name' ] }}.",
    );
  });

  test("a part that cannot exist is also found on a name that the template sets itself", () => {
    expect(refusal(key, "{% assign link = RESET_LINK %}{{ link.url }}")).toContain("{{ link.url }}");
    expect(refusal("ai.global_instructions", "{% assign person = user %}{{ person.uid }}")).toBeNull();
    expect(refusal(key, "{% assign p = APP_NAME | split: ' ' %}{{ p.first }}{{ p[0].size }}{{ p[-1] }}{{ p.last }}")).toBeNull();
  });

  test("a template that exceeds a limit is refused", () => {
    expect(refusal(key, "{% for i in (1..1000000000) %}{% endfor %}")).toBe(
      "Cloud cannot fill this template: Template rendering exceeded its memory limit",
    );
  });

  test("without any placeholder the message says so", () => {
    expect(templateProblemMessage(templateProblem("{{ X }}", [])!)).toBe("This template does not know {{ X }}. It has no placeholders.");
  });
});

describe("whether a template can be saved does not depend on guessed values", () => {
  // Real values have a form of their own. A condition on it hides a branch from every sample, and a part of it is not in one.
  const values: Record<string, string> = {
    TOKEN: "3f1c9a52-7d10-4b7e-9f0e-5a1f0c2d8e44",
    MAGIC_LINK: "https://cloud.example.test/auth/synthetic-link",
    RESET_LINK: "https://cloud.example.test/auth/synthetic-link",
    EXTEND_URL: "https://cloud.example.test/auth/extend",
    APP_NAME: "Cloud",
    CONTACT_EMAIL: "support@example.test",
    DISPLAY_NAME: "Ada Fixture",
    ACCOUNT_KIND: "Full account",
    EXPIRY: "31.01.2027",
    USERNAME: "ada",
    "user.mail": "ada@example.test",
    today: "Friday, January 1, 2027",
  };
  const fill = (key: string, template: string, change: Record<string, string> = {}) =>
    fillTemplateSetting(
      key,
      template,
      nestTemplateValues(Object.fromEntries(ofKey(key).templateVars!.map((name) => [name, change[name] ?? values[name] ?? ""]))),
    );

  test.each([
    ["mail.user_welcome_local", '{% if CONTACT_EMAIL contains "@" %}{{ CONTACT_EMAIL.name }}{% endif %}', "CONTACT_EMAIL.name"],
    [
      "mail.account_expiry_reminder",
      "{% case ACCOUNT_KIND %}{% when 'Full account' %}{{ EXTEND_URL.short }}{% endcase %}",
      "EXTEND_URL.short",
    ],
    ["mail.magic_link_login", "{% if APP_NAME == 'Cloud' %}{{ TOKEN.code }}{% else %}{{ TOKEN }}{% endif %}", "TOKEN.code"],
    ["ai.global_instructions", "{% if user.mail contains '@' %}{{ user.mail.domain }}{% endif %}", "user.mail.domain"],
  ])("%s: a part that does not exist is refused, also behind a condition on the real value", (key, template, part) => {
    expect(refusal(key, template)).toStartWith(`This template does not know {{ ${part} }}. It knows: `);
    expect(templateProblem(template, ofKey(key).templateVars)).toMatchObject({ kind: "placeholders", names: [part] });
  });

  test.each([
    ["mail.magic_link_login", '{% assign parts = TOKEN | split: "-" %}<p>{{ parts[0] }}</p>', "<p>3f1c9a52</p>"],
    ["mail.account_expiry_reminder", "{% assign p = DISPLAY_NAME | split: ' ' %}{{ p[0] }}", "Ada"],
    [
      "mail.user_welcome_freeipa",
      "{% assign p = EXPIRY | split: '.' %}{% if EXPIRY != blank %}{{ p[2] }}{% endif %}{{USERNAME}}",
      "2027ada",
    ],
    ["ai.global_instructions", "{% assign p = today | split: ', ' %}{{ p[2] }}", "2027"],
    ["mail.magic_link_login", "{% if TOKEN != blank %}{% assign code = TOKEN %}{% endif %}{{ code[0] }}", "3"],
    // Liquid takes a number behind a dot or in quotes for the same number in brackets.
    ["mail.magic_link_login", '{% assign parts = TOKEN | split: "-" %}<p>{{ parts.0 }}</p>', "<p>3f1c9a52</p>"],
    ["mail.account_expiry_reminder", "{% assign p = DISPLAY_NAME | split: ' ' %}Hi {{ p.0 }}{{ p[\"1\"] }}", "Hi AdaFixture"],
    ["mail.magic_link_login", '{{ TOKEN.0 }}{{ TOKEN["1"] }}', "3f"],
    ["ai.global_instructions", "{% assign m = user.mail | split: '@' %}{{ m.0 }}", "ada"],
    ["mail.magic_link_login", "{% for i in (1..2) %}{% if i == 2 %}{{ last }}{% endif %}{% assign last = TOKEN[i] %}{% endfor %}", "f"],
  ])("%s: a part of a real value stays allowed", (key, template, filled) => {
    expect(refusal(key, template)).toBeNull();
    expect(templateProblem(template, ofKey(key).templateVars)).toBeNull();
    expect(fill(key, template)).toBe(filled);
  });

  test.each(templates.map((def) => def.key))("%s: every way to write a name gets the same answer", (key) => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    const ways: { root: (name: string) => string; step: (step: string | number) => string }[] = [
      { root: (name) => name, step: (step) => (typeof step === "number" ? `[${step}]` : `.${step}`) },
      { root: (name) => name, step: (step) => `.${step}` },
      { root: (name) => name, step: (step) => `["${step}"]` },
      { root: (name) => `["${name}"]`, step: (step) => `['${step}']` },
      { root: (name) => `[ '${name}' ]`, step: (step) => (typeof step === "number" ? `[ ${step} ]` : `[ "${step}" ]`) },
    ];
    const ends: (string | number)[][] = [[], [0], [1], [400], ["size"], ["length"], [0, "size"], [0, 0], ["first"], ["url"], [0, "url"]];
    const data = { ...values, action: "user.create", provider: "local", profile: "user", category: "login" } as Record<string, string>;
    const filledWith = (template: string) =>
      key === "user.action_notice"
        ? renderAccountActionNotice(template, AccountActionNoticeSchema.parse({ action: "user.create", uid: "ada", name: "Ada Fixture" }))
        : fill(key, template, data);
    const check = (before: string, path: (string | number)[], after = "") => {
      const answers = ways.map(({ root, step }) => {
        const [first, ...steps] = path;
        const written = `${root(String(first))}${steps.map(step).join("")}`;
        const template = `${before}[{{ ${written} }}]${after}`;
        const problem = templateProblem(template, ofKey(key).templateVars);
        // The message shows the name as it was written.
        if (problem) expect(problem).toMatchObject({ kind: "placeholders", names: [written] });
        const saved = validateSettingInput(ofKey(key), template).ok;
        return { saved, hint: problem !== null, text: saved ? filledWith(template) : null };
      });
      for (const answer of answers) expect({ path, before, ...answer }).toEqual({ path, before, ...answers[0]! });
      return answers[0]!;
    };
    try {
      for (const name of ofKey(key).templateVars!) {
        const path = name.split(".");
        for (const end of ends) check("", [...path, ...end]);
        expect(check("", path)).toMatchObject({ saved: true, hint: false });
        for (const end of ends) check(`{% assign own = ${name} %}`, ["own", ...end]);
        for (const end of [...ends, ["last"], [0, 1]]) check(`{% assign own = ${name} | split: " " %}`, ["own", ...end]);
        for (const end of ends) check(`{% assign words = ${name} | split: " " %}{% for own in words %}`, ["own", ...end], "{% endfor %}");
        expect(check(`{% assign own = ${name} | split: " " %}`, ["own", 0])).toMatchObject({ saved: true, hint: false });
      }
      for (const end of ["index", "first", "length", "url"]) check("{% for i in (1..2) %}", ["forloop", end], "{% endfor %}");
    } finally {
      warned.mockRestore();
    }
  });

  test("whatever Liquid fills without a gap can be saved, in every way to write a part", () => {
    const allowed = ofKey("ai.global_instructions").templateVars!;
    const data = nestTemplateValues(Object.fromEntries(allowed.map((name) => [name, values[name] ?? `${name} 1`])));
    const subjects = [
      ["", "today"],
      ["", "user"],
      ["", "user.mail"],
      ["{% assign own = today %}", "own"],
      ["{% assign own = user %}", "own"],
      ["{% assign own = today | split: ' ' %}", "own"],
      ["{% assign own = today | split: ' ' | group_by: 'size' %}", "own"],
      ["{% assign own = today | size %}", "own"],
      ["{% assign own = (1..3) %}", "own"],
      ["{% capture own %}{{ today }}{% endcapture %}", "own"],
      ["{% assign words = today | split: ' ' %}{% for own in words %}", "own", "{% endfor %}"],
      ["{% for own in user %}", "own", "{% endfor %}"],
      ["{% for i in (1..3) %}", "forloop", "{% endfor %}"],
      ["", "'fixed text'"],
    ] as const;
    const names = ["size", "length", "first", "last", "name", "items", "index", "index0", "rindex", "rindex0", "mail", "uid", "url"];
    const parts = [
      ...names.flatMap((name) => [`.${name}`, `["${name}"]`]),
      ...["0", "1", "01"].flatMap((index) => [`.${index}`, `["${index}"]`, `[${index}]`]),
      ...["[-1]", "[appId]", "[today.size]"],
    ];
    const filled: string[] = [];
    const refused: string[] = [];
    for (const [before, name, after = ""] of subjects) {
      for (const part of parts) {
        for (const next of ["", ".size", ".first", ".0", "[0]"]) {
          const template = `${before}{{ ${name}${part}${next} }}${after}`;
          try {
            renderLiquidTemplate(template, data);
          } catch {
            continue;
          }
          filled.push(template);
          if (templateProblem(template, allowed)) refused.push(template);
        }
      }
    }
    expect(refused).toEqual([]);
    expect(filled.length).toBeGreaterThan(100);
  });

  test("what does not exist for one email leaves a gap, and the rest of the own text goes out", () => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const help = "Own text{% if CONTACT_EMAIL != blank %}{% assign help = CONTACT_EMAIL %}{% endif %} [{{ help }}]";
      expect(refusal("mail.password_reset", help)).toBeNull();
      expect(fill("mail.password_reset", help)).toBe("Own text [support@example.test]");
      expect(fill("mail.password_reset", help, { CONTACT_EMAIL: "" })).toBe("Own text []");
      // Filters that fail on a value pass it on. This branch is hidden from a sample as well.
      const filters =
        '{% if CONTACT_EMAIL contains "@" %}{{ APP_NAME | append }}|{{ CONTACT_EMAIL | base64_decode }}|{{ EXPIRY | where_exp: "i", "((" }}{% endif %}';
      expect(refusal("mail.user_welcome_freeipa", filters)).toBeNull();
      expect(fill("mail.user_welcome_freeipa", filters)).toBe("Cloud|support@example.test|31.01.2027");
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
    }
  });
});

describe("filling a stored template", () => {
  const key = "mail.magic_link_login";
  const secret = "synthetic-code-4711";
  const values = { TOKEN: secret, MAGIC_LINK: `https://cloud.example.test/auth/${secret}`, APP_NAME: "Cloud" };
  let warned: ReturnType<typeof spyOn<typeof console, "warn">>;
  let failed: ReturnType<typeof spyOn<typeof console, "error">>;
  beforeEach(() => {
    warned = spyOn(console, "warn").mockImplementation(() => {});
    failed = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    failed.mockRestore();
  });

  test("a valid template is used as it is", () => {
    expect(fillTemplateSetting(key, "<p>{{ TOKEN }}</p>", values)).toBe(`<p>${secret}</p>`);
    // Strict Liquid fails here with "undefined variable: APP_NAME.<the code>", which no log may hold.
    expect(fillTemplateSetting(key, "<p>{{ APP_NAME[TOKEN] }}</p>", values)).toBe("<p></p>");
    expect(warned).not.toHaveBeenCalled();
  });

  test.each([
    ["an unknown placeholder", "{{ TOKEN }} {{ MAGIC_LNK }}", { reason: "placeholders", unknownPlaceholders: ["MAGIC_LNK"] }],
    ["a part that no text has", "{{ TOKEN.code }}", { reason: "placeholders", unknownPlaceholders: ["TOKEN.code"] }],
    ["broken syntax", "{% if TOKEN %}open", { reason: "unreadable" }],
  ])("%s gives way to the shipped text, and the log names the setting without a value", (_, template, logged) => {
    const filled = fillTemplateSetting(key, template, values);
    expect(filled).toBe(renderLiquidTemplate(String(ofKey(key).default), values));
    expect(filled).toContain(secret);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]!.at(-1)).toEqual({ setting: key, ...logged });
    expect(JSON.stringify([...warned.mock.calls, ...failed.mock.calls])).not.toContain(secret);
  });
});
