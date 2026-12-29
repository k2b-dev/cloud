import { assistantPlugin } from "@k2b/fibel/plugins";

/**
 * Longest time one answer may take, with all model calls of the question. The assistant then ends it. It waits up to
 * 60 seconds for the first byte of a model call and between two bytes (`patches/@k2b%2Ffibel@0.12.1.patch`).
 */
export const assistantAnswerSeconds = 120;

/**
 * Idle limit of the web server. Without one, Bun closes a connection after 10 seconds without data, which a model that
 * reads and thinks exceeds. The limit is above the longest answer, so the assistant's own limit ends a slow answer
 * first, and a connection that silently went away is still closed. Bun allows at most 255.
 */
export const serverIdleSeconds = assistantAnswerSeconds + 30;

/** The assistant of the website. */
export const cloudAssistant = (provider: Parameters<typeof assistantPlugin>[0]["provider"]) =>
  assistantPlugin({
    provider,
    launcherLabel: "Ask Cloud",
    resume: true,
    searchScope: "site",
    limits: {
      // One turn is one call of the model. Measured with the model of the website, common questions that get an answer
      // need up to 5 calls; two more are in reserve.
      maxTurns: 7,
      // Fibel's default of 600 ends a longer answer without a message. The longest measured call used 1343 tokens,
      // reasoning included.
      maxOutputTokens: 2000,
      requestTimeoutMs: assistantAnswerSeconds * 1000,
    },
    systemPrompt: `
      Cloud is an open-source application platform for building and
      operating applications on the user's own infrastructure.
      Answer only questions about Cloud, its APIs, operation, and its
      shared UI components. Use the documentation tools for detailed,
      procedural, configuration, API, code, or exact-behavior claims.
      Prefer concise, practical answers and clearly state when the
      documentation does not contain the requested information.
    `,
  });
