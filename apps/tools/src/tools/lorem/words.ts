const WORDS = [
  "lorem",
  "ipsum",
  "dolor",
  "sit",
  "amet",
  "consectetur",
  "adipiscing",
  "elit",
  "sed",
  "do",
  "eiusmod",
  "tempor",
  "incididunt",
  "ut",
  "labore",
  "et",
  "dolore",
  "magna",
  "aliqua",
  "enim",
  "ad",
  "minim",
  "veniam",
  "quis",
  "nostrud",
  "exercitation",
  "ullamco",
  "laboris",
  "nisi",
  "aliquip",
  "ex",
  "ea",
  "commodo",
  "consequat",
  "duis",
  "aute",
  "irure",
  "in",
  "reprehenderit",
  "voluptate",
  "velit",
  "esse",
  "cillum",
  "fugiat",
  "nulla",
  "pariatur",
  "excepteur",
  "sint",
  "occaecat",
  "cupidatat",
  "non",
  "proident",
  "sunt",
  "culpa",
  "qui",
  "officia",
  "deserunt",
  "mollit",
  "anim",
  "id",
  "est",
  "laborum",
  "cras",
  "justo",
  "odio",
  "dapibus",
  "ac",
  "facilisis",
  "egestas",
  "maecenas",
  "faucibus",
  "porta",
  "lacus",
  "viverra",
  "accumsan",
  "pellentesque",
  "habitant",
  "morbi",
  "tristique",
  "senectus",
  "netus",
  "malesuada",
  "fames",
  "turpis",
  "integer",
  "feugiat",
  "scelerisque",
  "varius",
  "nunc",
  "mattis",
  "enim",
  "blandit",
  "volutpat",
  "pretium",
  "aenean",
  "pharetra",
  "vulputate",
  "leo",
  "vel",
  "augue",
  "cursus",
];

const randomWord = () => WORDS[Math.floor(Math.random() * WORDS.length)]!;
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type Mode = "paragraphs" | "sentences" | "words";

export const maxCount: Record<Mode, number> = { paragraphs: 20, sentences: 50, words: 500 };

const generateSentence = (): string => {
  const len = 5 + Math.floor(Math.random() * 10);
  const words: string[] = [];
  for (let i = 0; i < len; i++) words.push(randomWord());
  words[0] = capitalize(words[0]!);
  return words.join(" ") + ".";
};

const generateParagraph = (): string => {
  const len = 3 + Math.floor(Math.random() * 5);
  const sentences: string[] = [];
  for (let i = 0; i < len; i++) sentences.push(generateSentence());
  return sentences.join(" ");
};

/** The placeholder text as its paragraphs; only paragraphs come as more than one. */
export const placeholderText = (mode: Mode, amount: number): string[] => {
  if (mode === "paragraphs") return Array.from({ length: amount }, generateParagraph);
  if (mode === "sentences") return [Array.from({ length: amount }, generateSentence).join(" ")];
  const words = Array.from({ length: amount }, randomWord);
  words[0] = capitalize(words[0]!);
  return [`${words.join(" ")}.`];
};
