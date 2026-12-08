import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

const workflowSchema = z.object({
  jobs: z.record(z.string(), z.object({ steps: z.array(z.object({ run: z.string().optional() })).default([]) })),
});

/**
 * release.yml checks out the release commit, which can predate the install
 * action when an older release is finished again, so it keeps `bun ci`.
 */
const exempt = new Set(["release.yml"]);

/** Literal commands only: not a shell interpreter (no variable expansion or npm). */
const shellInstalls = (source: string): string[] => {
  const found: string[] = [];
  let words: string[] = [];
  let word = "";
  let quote = "";
  const finishWord = () => {
    if (word) words.push(word);
    word = "";
  };
  const finishCommand = () => {
    finishWord();
    while (/^[A-Za-z_]\w*=/.test(words[0] ?? "")) words.shift();
    if (/(?:^|\/)bun$/.test(words[0] ?? "") && /^(?:ci|install|i)$/.test(words[1] ?? "")) found.push(words.slice(0, 2).join(" "));
    if (/^(?:\/bin\/)?(?:ba)?sh$/.test(words[0] ?? "") && words[1] === "-c") found.push(...shellInstalls(words[2] ?? ""));
    words = [];
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i] ?? "";
    if (char === "\\" && quote !== "'") {
      word += source[++i] ?? "";
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "#" && !word) {
      while (i < source.length && source[i] !== "\n") i++;
      finishCommand();
      continue;
    }
    if (/[;|&(){}\n]/.test(char)) finishCommand();
    else if (/\s/.test(char)) finishWord();
    else word += char;
  }
  finishCommand();
  return found;
};

const dockerfileInstalls = (text: string): { line: number; command: string }[] => {
  const lines = text.split(/\r?\n/);
  const found: { line: number; command: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const run = /^[ \t]*RUN[ \t]+(.*)$/i.exec(lines[i] ?? "");
    if (!run) continue;
    const line = i + 1;
    let command = run[1] ?? "";
    while (/\\$/.test(command)) {
      const next = lines[++i];
      if (next === undefined) break;
      if (/^[ \t]*#/.test(next)) continue;
      command = command.slice(0, -1) + next;
    }
    // Docker RUN options precede both shell commands and heredoc delimiters.
    command = command.replace(/^(?:--\S+[ \t]+)+/, "");
    const heredoc = /<<(-?)[ \t]*(['"]?)(\w+)\2/.exec(command);
    const prefix = heredoc ? command.slice(0, heredoc.index).trim() : "";
    if (heredoc && /^(?:(?:\/bin\/)?(?:ba)?sh|cat|echo)?$/.test(prefix)) {
      const body: string[] = [];
      while (++i < lines.length) {
        const next = heredoc[1] ? (lines[i] ?? "").replace(/^\t+/, "") : (lines[i] ?? "");
        if (next === heredoc[3]) break;
        body.push(next);
      }
      // RUN <<EOF and RUN sh <<EOF execute the body; cat/echo heredocs are data.
      command = !prefix || /^(?:\/bin\/)?(?:ba)?sh$/.test(prefix) ? body.join("\n") : prefix;
    }
    let installs: string[];
    if (/^\s*\[\s*"/.test(command)) {
      try {
        const parsed = z.array(z.string()).safeParse(JSON.parse(command));
        const words = parsed.success ? parsed.data : [];
        if (/(?:^|\/)bun$/.test(words[0] ?? "") && /^(?:ci|install|i)$/.test(words[1] ?? "")) installs = [words.slice(0, 2).join(" ")];
        else installs = /^(?:\/bin\/)?(?:ba)?sh$/.test(words[0] ?? "") && words[1] === "-c" ? shellInstalls(words[2] ?? "") : [];
      } catch {
        installs = [];
      }
    } else installs = shellInstalls(command);
    found.push(...installs.map((command) => ({ line, command })));
  }
  return found;
};

/** Workflows and images use the same bounded installer. */
export const rule: Rule = {
  name: "ci-install",
  description: "workflow and Dockerfile dependency installs use the bounded installer",
  run: async ({ workspaceRoot }) => {
    const directory = join(workspaceRoot, ".github", "workflows");
    const findings: Finding[] = [];
    for (const name of readdirSync(directory)
      .filter((name) => name.endsWith(".yml") && !exempt.has(name))
      .sort()) {
      const file = join(directory, name);
      const text = readFileSync(file, "utf8");
      const parsed = workflowSchema.safeParse(Bun.YAML.parse(text));
      if (!parsed.success) {
        findings.push({ file, message: `unexpected workflow shape:\n${z.prettifyError(parsed.error)}` });
        continue;
      }
      for (const [id, job] of Object.entries(parsed.data.jobs)) {
        let cursor = Math.max(0, text.indexOf(`\n  ${id}:`));
        for (const step of job.steps) {
          if (step.run === undefined) continue;
          const runStart = /\brun:/.exec(text.slice(cursor));
          if (runStart) cursor += runStart.index + runStart[0].length;
          for (const match of step.run.matchAll(/\bbun\s+(?:ci|install)\b/g)) {
            const index = text.indexOf(match[0], cursor);
            findings.push({
              file,
              line: text.slice(0, index === -1 ? cursor : index).split("\n").length,
              message: `${match[0]} bypasses the bounded install and cache; use ./.github/actions/install`,
            });
            if (index !== -1) cursor = index + match[0].length;
          }
        }
      }
    }
    for (const file of listFiles(workspaceRoot, /^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/).sort()) {
      const text = readFileSync(file, "utf8");
      const imageLine = text.split(/\r?\n/).findIndex((line) => !/^\s*#/.test(line) && /scripts\/ci-install\.ts\b.*--image\b/.test(line));
      if (imageLine !== -1 && !/^[ \t]*ARG[ \t]+INSTALL_LIMIT_SECONDS(?:[= \t]|$)/im.test(text)) {
        findings.push({
          file,
          line: imageLine + 1,
          message: "image installer requires ARG INSTALL_LIMIT_SECONDS (empty by default for local builds)",
        });
      }
      for (const install of dockerfileInstalls(text)) {
        findings.push({
          file,
          line: install.line,
          message: `${install.command} bypasses the image install bound; copy scripts/ci-install.ts and run bun scripts/ci-install.ts --image instead`,
        });
      }
    }
    return findings;
  },
};
