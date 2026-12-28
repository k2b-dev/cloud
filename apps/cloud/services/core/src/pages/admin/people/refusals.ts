import type { PeopleMessages } from "./messages";

/** Why a deed was refused: each reason at the field it is about; `words` are about the whole deed and stand beside the buttons. */
export type Refusal = Partial<Record<"givenname" | "sn" | "displayName" | "email" | "groupIds" | "lastDay" | "words", string>>;

/** One part of a refused body, in the page's words; undefined for a field no dialog has. */
const partOf = (field: string, said: string, t: PeopleMessages): Refusal | undefined => {
  const max = Number(/<=(\d+)/.exec(said)?.[1]);
  const name = max ? t.nameTooLong({ max }) : t.required;
  switch (field) {
    case "givenname":
      return { givenname: name };
    case "sn":
      return { sn: name };
    case "displayName":
      return { displayName: name };
    case "email":
      return { email: t.emailInvalid };
    case "groupIds":
      return { groupIds: max ? t.tooManyGroups({ max }) : t.groupsRefused };
    case "lastDay":
      return { lastDay: t.dayInvalid };
  }
};

/**
 * Sorts a refusal to its fields. The server names each wrong field of a body before its reason ("givenname: …, email: …").
 * The service refuses without a code of its own, but names the address, the groups or the last day.
 */
export const refusalOf = (answer: { status: number; message: string }, t: PeopleMessages, kind?: "person" | "guest"): Refusal => {
  const { status, message } = answer;
  if (status === 409 && /e-?mail/i.test(message)) return { email: t.emailTaken };
  if (status !== 400) return { words: message };
  if (/groups can be chosen/i.test(message)) return { groupIds: t.groupsRefused };
  if (/expiration date/i.test(message)) return { lastDay: t.noLastDay };
  if (/need an email/i.test(message)) return { email: t.required, words: kind === "person" ? t.emailNeeded : undefined };
  const refusal: Refusal = {};
  const rest: string[] = [];
  for (const part of message.split(/, (?=\w+(?:\.\d+)?: )/)) {
    const [, field = "", said = ""] = /^(\w+)(?:\.\d+)?: (.*)$/s.exec(part) ?? [];
    const at = partOf(field, said, t);
    if (at) Object.assign(refusal, at);
    else rest.push(part);
  }
  return rest.length ? { ...refusal, words: rest.join(", ") } : refusal;
};
