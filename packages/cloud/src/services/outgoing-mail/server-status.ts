/**
 * A mail server has read the mail before it answers, and it may repeat parts of it in the words after the status codes.
 * The log of a mail that carries access therefore keeps the codes and drops the words.
 */

/** The status codes that start an SMTP answer, such as `554 5.7.1`. */
export const smtpStatus = (answer: string): string => {
  const [, code, detail] = answer.match(/^([2-5]\d{2})(?:[ -]([245]\.\d{1,3}\.\d{1,3})(?!\S))?(?!\d)/) ?? [];
  return [code, detail].filter(Boolean).join(" ");
};

/** The status codes of a reason from a delivery report, such as `5.1.1 550` for `5.1.1 smtp; 550 Unknown recipient`. */
export const bounceStatus = (reason: string): string => {
  const detail = reason.match(/^[245]\.\d{1,3}\.\d{1,3}(?!\S)/)?.[0];
  const code = reason.match(/^\S+\s+smtp;\s*([2-5]\d{2})(?!\d)/i)?.[1];
  return [detail, code].filter(Boolean).join(" ") || "Delivery failed.";
};

/** An SMTP error with its own words and the server's status codes. An error without a server's answer stays as it is. */
export const withoutServerWords = (error: unknown): unknown => {
  if (!(error instanceof Error) || !("response" in error) || typeof error.response !== "string" || !error.response) return error;
  const own = error.message.endsWith(`: ${error.response}`) ? error.message.slice(0, -error.response.length - 2) : "SMTP delivery failed";
  const status = smtpStatus(error.response);
  return new Error(status ? `${own}: ${status}` : `${own}.`);
};
