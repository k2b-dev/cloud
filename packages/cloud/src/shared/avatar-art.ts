import type { AvatarConfig, PersonAvatar, RobotAvatar } from "../contracts/avatar";

/**
 * Draws built avatars as SVG: flat shapes on a 96 × 96 canvas with their own background, so they read the same on light
 * and dark surfaces. The server serves this markup under the account's avatar URL and the browser previews the same
 * markup while someone builds, so both always agree. The output contains only shapes drawn from fixed ids: no text,
 * no links, no scripts and no input from the config other than ids.
 *
 * Raise `AVATAR_RENDERER_REVISION` whenever a drawing changes, so stored avatars get a new hash and caches refetch.
 */
export const AVATAR_RENDERER_REVISION = 2;

type Swatch = { id: string; color: string };

/** Skin tones from light to very dark. */
export const SKIN_TONE_COLORS: Record<PersonAvatar["skin"], string> = {
  s1: "#ffddbd",
  s2: "#f2b485",
  s3: "#da8c5c",
  s4: "#b36c4b",
  s5: "#8b513b",
  s6: "#633827",
};

export const HAIR_COLORS: Record<PersonAvatar["hairColor"], string> = {
  black: "#322535",
  dark: "#57332b",
  brown: "#84432c",
  blond: "#edb852",
  red: "#be592e",
  grey: "#9c9a98",
  white: "#e4dfcf",
  blue: "#3f6fd6",
  pink: "#df749e",
  purple: "#5a4495",
};

const PERSON_BACKGROUNDS: Record<PersonAvatar["bg"], string> = {
  sky: "#a5d9f1",
  mint: "#b9e8d2",
  lilac: "#e1d6fc",
  peach: "#ffcf9f",
  rose: "#ffbfc0",
  sand: "#f4e3a9",
  stone: "#c9d5e0",
  teal: "#8ddadf",
};
const SHIRT_COLORS: Record<NonNullable<PersonAvatar["shirt"]>, string> = {
  blue: "#145ca5",
  teal: "#177369",
  red: "#bd452c",
  purple: "#3d326e",
  navy: "#303d52",
  cream: "#fff4da",
  berry: "#8c3555",
};
const HEAD_COLORS: Record<NonNullable<PersonAvatar["headColor"]>, string> = {
  sapphire: "#38539a",
  jade: "#18766e",
  clay: "#a34b43",
  plum: "#71417e",
  navy: "#344459",
  ochre: "#ce8b45",
  denim: "#5080ae",
  rose: "#b65d7b",
};

const COORDINATED_COLOURS = {
  sky: { shirt: "blue", headColor: "sapphire" },
  mint: { shirt: "teal", headColor: "jade" },
  sand: { shirt: "cream", headColor: "ochre" },
  rose: { shirt: "berry", headColor: "rose" },
  lilac: { shirt: "purple", headColor: "plum" },
  stone: { shirt: "navy", headColor: "navy" },
  peach: { shirt: "red", headColor: "clay" },
  teal: { shirt: "teal", headColor: "denim" },
} as const;

/** Earlier v1 portraits had coordinated colours. Resolve them without rewriting stored configs. */
export function personClothes(config: PersonAvatar) {
  const colours = COORDINATED_COLOURS[config.bg];
  return { shirt: config.shirt ?? colours.shirt, headColor: config.headColor ?? colours.headColor };
}

export const avatarHairCovered = (config: AvatarConfig) =>
  config.kind === "person" && (config.head === "hijab" || config.head === "turban" || config.head === "cap" || config.head === "beanie");

/** The original palette still supplies robot backgrounds. */
export const BACKGROUND_COLORS: Record<PersonAvatar["bg"], { background: string; accent: string }> = {
  sky: { background: "#d7e8fb", accent: "#2f6fd0" },
  mint: { background: "#d3efe1", accent: "#1d9268" },
  sand: { background: "#f5e6c6", accent: "#c0802a" },
  rose: { background: "#f7dbe1", accent: "#cc506c" },
  lilac: { background: "#e5defa", accent: "#7354d4" },
  stone: { background: "#e6e4e1", accent: "#57534e" },
  peach: { background: "#fbe0cf", accent: "#d9632f" },
  teal: { background: "#cdeded", accent: "#15837f" },
};

export const ROBOT_BODY_COLORS: Record<RobotAvatar["color"], string> = {
  steel: "#9aa5b1",
  white: "#e4e7eb",
  blue: "#5b8def",
  teal: "#2fb5a8",
  coral: "#f07a5f",
  yellow: "#f2c03a",
  purple: "#9b7be8",
  graphite: "#4b5563",
};

/** Swatches for pickers, in shape-set order. */
export const avatarSwatches = {
  skin: Object.entries(SKIN_TONE_COLORS).map(([id, color]) => ({ id, color })) as Swatch[],
  hairColor: Object.entries(HAIR_COLORS).map(([id, color]) => ({ id, color })) as Swatch[],
  bg: Object.entries(BACKGROUND_COLORS).map(([id, colors]) => ({ id, color: colors.background })) as Swatch[],
  personBg: Object.entries(PERSON_BACKGROUNDS).map(([id, color]) => ({ id, color })),
  shirt: Object.entries(SHIRT_COLORS).map(([id, color]) => ({ id, color })),
  headColor: Object.entries(HEAD_COLORS).map(([id, color]) => ({ id, color })),
  robotColor: Object.entries(ROBOT_BODY_COLORS).map(([id, color]) => ({ id, color })) as Swatch[],
};

/** Darkens (`amount` towards black) or lightens (`towardsWhite`) a hex colour. */
export const mixColor = (hex: string, amount: number, towardsWhite = false): string => {
  const value = Number.parseInt(hex.slice(1), 16);
  const target = towardsWhite ? 255 : 0;
  const channel = (shift: number) => {
    const current = (value >> shift) & 255;
    return Math.round(current + (target - current) * amount);
  };
  return `#${((1 << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).slice(1)}`;
};

/** WCAG relative luminance of a hex colour. */
export const relativeLuminance = (hex: string): number => {
  const value = Number.parseInt(hex.slice(1), 16);
  const linear = (channel: number) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear((value >> 16) & 255) + 0.7152 * linear((value >> 8) & 255) + 0.0722 * linear(value & 255);
};

export const contrastRatio = (a: string, b: string): number => {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

/** Alpha-blends `top` over `bottom`; used where a face mark is drawn half transparent. */
export const blendColor = (top: string, bottom: string, alpha: number): string => {
  const t = Number.parseInt(top.slice(1), 16);
  const b = Number.parseInt(bottom.slice(1), 16);
  const channel = (shift: number) => Math.round(((t >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha));
  return `#${((1 << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).slice(1)}`;
};

const INK = "#261e2b";
const LIP = "#ffdebe";
const SCLERA_ALPHA = 0.8;

/**
 * The colours of the face marks on one skin tone. Lines use the dark ink where it reaches 3:1 against the skin and a
 * warm light tone where it does not, so eyes and mouth stay readable on every skin tone.
 */
export const personFaceColors = (skin: PersonAvatar["skin"]) => {
  const skinColor = SKIN_TONE_COLORS[skin];
  const line = contrastRatio(INK, skinColor) >= 3 ? INK : LIP;
  return { skin: skinColor, ink: INK, line, sclera: blendColor("#ffffff", skinColor, SCLERA_ALPHA) };
};

/** The portrait artwork uses a 120-unit grid scaled to the shared 96 px canvas. */
const path = (d: string, fill: string, evenOdd = false) => `<path d="${d}" fill="${fill}"${evenOdd ? ' fill-rule="evenodd"' : ""}/>`;
const line = (d: string, stroke: string, width = 2) => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}"/>`;
const dot = (x: number, y: number, r: number, fill: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;

export const PERSON_MOUTH_SPANS: Record<PersonAvatar["mouth"], [number, number]> = {
  smile: [52, 68],
  grin: [51, 69],
  neutral: [55, 65],
  oh: [56, 64],
  smirk: [53, 68],
  soft: [55, 65],
  beam: [51, 69],
};
export const MOUSTACHE_PATH = "M45 69C50 70 54 63 60 66C66 63 70 70 75 69Q71 73 64 69Q61 68 60 67Q54 70 50 71Q47 71 45 69";

export const personMouthMarkup = (config: PersonAvatar): string => {
  const { ink, line: stroke } = personFaceColors(config.skin);
  const [left, right] = PERSON_MOUTH_SPANS[config.mouth];
  switch (config.mouth) {
    case "smile":
      return line(`M${left} 71Q60 78 ${right} 71`, stroke, 2.3);
    case "grin":
      return (
        path(`M${left} 70Q60 72 ${right} 70Q67 79 60 79Q53 79 51 70`, ink) +
        path("M53 71Q60 73 67 71L66 73.3Q60 75 54 73.3Z", "#fffdf9") +
        path("M56 77Q60 74 64 77Q60 80 56 77", "#e9807d")
      );
    case "soft":
      return line(`M${left} 73Q60 75 ${right} 72`, stroke);
    case "neutral":
      return line(`M${left} 73H${right}`, stroke);
    case "smirk":
      return line(`M${left} 73Q64 76 ${right} 70`, stroke, 2.2) + line("M66 70L69 71", stroke, 1.6);
    case "beam":
      return `<path d="M${left} 70Q60 72 ${right} 70Q60 82 51 70" fill="#fffdf5" stroke="${ink}" stroke-width="1.55"/>`;
    case "oh":
      return (
        `<ellipse cx="60" cy="74" rx="${(right - left) / 2}" ry="4" fill="${ink}" stroke="${stroke}" stroke-width="1"/>` +
        path("M58 76Q60 73 62 76Q60 79 58 76", "#de7379")
      );
  }
};

export const personEyesMarkup = (config: PersonAvatar): string => {
  const { ink, line: stroke, sclera } = personFaceColors(config.skin);
  const eye = (x: number) => {
    const happy = line(`M${x - 4} 56q4 -6 8 0`, stroke, 2.25);
    switch (config.eyes) {
      case "dots":
        return dot(x, 55, 2.4, stroke);
      case "ovals":
        return (
          `<ellipse cx="${x}" cy="55" rx="4.3" ry="5" fill="${sclera}"/><ellipse cx="${x}" cy="55" rx="2.8" ry="4" fill="${ink}"/>` +
          dot(x + 1, 53.5, 1, "#ffffff")
        );
      case "happy":
        return happy;
      case "sparkle":
        return dot(x, 55, 4, ink) + dot(x + 1.3, 53.6, 1.3, "#ffffff");
      case "wink":
        return x === 48 ? dot(x, 55, 2.4, stroke) : happy;
      case "calm":
        return line(`M${x - 4} 54q4 5 8 0`, stroke, 2.2);
      case "almond":
        return (
          path(`M${x - 6} 55q6 -8 12 0q-6 7 -12 0`, "#fffaf3") +
          dot(x, 54.7, 3, ink) +
          dot(x + 0.8, 53.6, 0.9, "#ffffff") +
          line(`M${x - 6} 55q6 -8 12 0`, ink, 1.4)
        );
      case "curious":
        return line(`M${x - 4} 55q3 -6 8 -2`, stroke, 1.7) + dot(x + 1, 55, 2.6, stroke);
    }
  };
  return eye(48) + eye(72);
};

export const personGlassesMarkup = (config: PersonAvatar): string => {
  if (config.glasses === "none") return "";
  const { ink, line: stroke } = personFaceColors(config.skin);
  const frame = config.glasses === "red" ? "#a44728" : "#1c2a43";
  const lenses = [48, 73]
    .map((x) => {
      switch (config.glasses) {
        case "round":
          return `<circle cx="${x}" cy="55" r="10.5"/>`;
        case "half":
          return line(`M${x - 10} 50q10 -4 20 0`, frame, 3) + line(`M${x - 10} 50q0 13 10 13t10 -13`, frame, 1.2);
        case "sun":
          return `<path d="M${x - 10} 48h20v7q0 9 -10 9t-10 -9Z" fill="${ink}" fill-opacity="1" stroke="${stroke}" stroke-width="1.4"/>`;
        default:
          return `<rect x="${x - 10}" y="48" width="20" height="15" rx="4"/>`;
      }
    })
    .join("");
  return `<g fill="#e1f8ff" fill-opacity=".12" stroke="${frame}" stroke-width="2.6">${lenses}<path fill="none" d="M58 54Q60 52 63 54M33 53L37 54M84 54L88 53"/></g>`;
};

/** The face, beard and opening in the scarf share one contour, including on a square chin. */
const JAW: Record<PersonAvatar["face"], string> = {
  oval: "C85 77 74 87 60 87C46 87 35 77 34 58",
  round: "C86 73 75 84 60 84C45 84 34 73 34 58",
  square: "L85 72Q84 86 69 86H51Q36 86 35 72L34 58",
};

function beardMarkup(config: PersonAvatar, hair: string, jaw: string) {
  switch (config.beard) {
    case "none":
      return "";
    case "stubble":
      return (
        path(`M34 58Q40 75 49 72Q60 67 71 72Q80 74 86 58${jaw}Z`, hair + "48") +
        line(
          "M42 75l.4 1M45 77l.3 1M48 80l.3 .8M52 81l.2 1M56 82v1M60 82v1M64 82v1M68 81l-.2 1M72 80l-.3 .8M75 77l-.3 1M78 75l-.4 1",
          hair + "99",
          1.05,
        )
      );
    case "full":
      return (
        path(`M34 58Q39 70 48 68Q60 63 72 68Q81 70 86 58${jaw}Z M48 70Q60 66 72 70C72 84 48 84 48 70Z`, hair, true) +
        line("M40 72Q42 77 47 79M72 80L75 77", "#ffffff22", 1.7)
      );
    case "moustache":
      return path(MOUSTACHE_PATH, hair);
    case "goatee":
      return path("M48 72Q50 79 57 80L60 80L63 80Q70 79 72 72L70 85Q60 92 50 85Z", hair) + line("M56 85Q59 86 63 85", "#ffffff38", 1.5);
  }
}

const HAIR_FRONT: Record<PersonAvatar["hair"], string> = {
  none: "",
  short:
    "M32 59C26 51 24 31 37 25C40 14 55 18 64 12C70 9 73 12 70 17Q79 19 85 12C97 22 89 32 84 34Q94 39 85 57L81 55Q79 38 74 35Q62 44 43 37Q37 40 36 57Z",
  long: "M30 62Q20 21 51 19Q76 8 88 34L91 64L81 55Q80 41 61 32Q53 45 34 48L35 61Z",
  buzz: "M31 57Q25 37 34 27C57 10 92 19 86 55L82 57L78 37Q55 40 40 36L35 58Z",
  curly: "M31 65Q13 41 34 32Q28 22 44 21Q54 10 62 20Q80 11 84 28Q100 30 88 54L82 54Q76 37 67 37Q62 43 55 37Q47 47 40 40L36 56Z",
  bob: "M28 66Q19 27 44 21C63 10 90 23 90 47L89 67L81 61L77 43H60L57 34L54 43H39L34 63Z",
  bun: "M31 53C29 27 42 17 60 17S91 27 89 53C83 40 74 33 60 33S37 40 31 53Z",
  locs: "M30 52C27 26 43 16 60 16S93 26 90 52C82 40 72 35 60 35S38 40 30 52Z",
  afro: "M30 52C27 26 43 16 60 16S93 26 90 52C82 40 72 35 60 35S38 40 30 52Z",
};

function hairBehind(style: PersonAvatar["hair"], hair: string) {
  switch (style) {
    case "long":
      return path("M28 48Q26 80 20 91Q45 109 96 92L89 42Z", hair);
    case "bob":
      return path("M28 48L24 85Q60 95 96 85L89 42Z", hair);
    case "curly":
      return dot(35, 39, 14, hair) + dot(47, 25, 15, hair) + dot(63, 24, 16, hair) + dot(78, 33, 16, hair) + dot(86, 45, 11, hair);
    case "afro":
      return dot(60, 45, 39, hair);
    case "bun":
      return dot(60, 16, 11, hair);
    case "locs":
      return [23, 31, 39, 47, 55, 63, 71, 79, 87]
        .map((x) => `<rect x="${x}" y="32" width="7.5" height="${x < 38 || x > 76 ? 72 : 55}" rx="4" fill="${hair}"/>`)
        .join("");
    default:
      return "";
  }
}

function headwear(config: PersonAvatar, cloth: string, jaw: string) {
  const shade = mixColor(cloth, 0.18);
  switch (config.head) {
    case "none":
      return "";
    case "hijab":
      return (
        path(
          `M18 103Q25 72 24 47Q28 14 60 14Q96 14 96 53Q94 77 106 101Q92 107 83 105Q85 114 87 122Q69 117 56 113Q37 108 18 103Z M34 58C35 41 45 39 61 29C74 34 86 42 86 58${jaw}Z`,
          cloth,
          true,
        ) +
        path("M60 87C75 87 85 74 86 59Q91 91 40 108L30 105Q55 98 60 87", "#17153635") +
        path("M28 66Q32 95 83 105L86 119C52 110 24 94 28 66", "#15193231") +
        line("M30 46Q32 31 46 22M47 98Q58 103 76 107", "#ffffff35", 2.4) +
        path("M35 53Q40 30 61 27Q84 36 85 54Q78 38 61 32Q53 37 45 41Q38 45 35 53", "#16183f44")
      );
    case "cap":
      return (
        path("M28 41Q23 14 54 11Q88 5 92 39L84 41Q71 32 35 42Z", cloth) +
        dot(59, 10, 3.8, cloth) +
        line("M58 14Q45 18 43 36M61 14Q74 17 76 35", "#00000029", 1.7) +
        path("M27 40Q46 25 85 33Q100 32 106 39Q104 46 91 45Q57 34 32 44Z", cloth) +
        path("M27 40Q66 25 106 39Q104 46 91 45Q59 35 32 44Z", "#17133440") +
        path("M56 22L61 19L66 22V27L61 30L56 27Z", "#ffffffce") +
        line("M40 35Q68 28 91 34", "#ffffff48", 1.5)
      );
    case "beanie":
      return (
        path("M29 40C27 20 44 10 60 10S93 20 91 40Z", cloth) +
        `<rect x="26" y="32" width="68" height="10" rx="5" fill="${shade}"/>` +
        dot(60, 10, 6, shade)
      );
    case "turban":
      return path("M28 47C22 23 43 9 60 10S98 23 92 47C84 38 72 32 60 37C48 32 36 38 28 47Z", cloth) + line("M36 24Q60 39 84 20", shade, 3);
    case "kippa":
      return path("M43 23Q60 3 77 23Q60 20 43 23Z", cloth);
    case "phones":
      return (
        line("M28 56C24 3 96 3 92 56", shade, 4) +
        `<rect x="22" y="48" width="12" height="20" rx="6" fill="${cloth}"/><rect x="86" y="48" width="12" height="20" rx="6" fill="${cloth}"/>`
      );
  }
}

const BROWS: Record<PersonAvatar["brows"], string> = {
  none: "",
  straight: "M42 43H52M68 43H78",
  arched: "M42 44Q46 41 52 43M68 43Q74 40 79 44",
  thick: "M42 44L52 42M68 42L78 44",
  raised: "M42 42Q46 38 52 41M68 43H78",
};

export const AVATAR_CROPS = {
  full: "0 0 96 96",
  personThumbnail: "12 2 72 72",
  robotThumbnail: "8 0 80 80",
  eyes: "23.2 20 49.6 49.6",
  mouth: "31.2 40 33.6 33.6",
  beard: "23.2 31.2 49.6 49.6",
  glasses: "17.6 12.8 60.8 60.8",
} as const;
export type AvatarCrop = "full" | "thumbnail" | "eyes" | "mouth" | "beard" | "glasses";

const svg = (parts: string[], viewBox: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="96" height="96">${parts.join("")}</svg>`;

export function renderPersonAvatar(config: PersonAvatar, crop: AvatarCrop = "full"): string {
  const skin = SKIN_TONE_COLORS[config.skin];
  const hair = HAIR_COLORS[config.hairColor];
  const colours = personClothes(config);
  const shirt = SHIRT_COLORS[colours.shirt];
  const cloth = HEAD_COLORS[colours.headColor];
  const jaw = JAW[config.face];
  const scarf = config.head === "hijab";
  const covered = avatarHairCovered(config);
  const p = [
    '<g transform="scale(.8)" stroke-linecap="round" stroke-linejoin="round">',
    path("M0 0H120V120H0Z", PERSON_BACKGROUNDS[config.bg]),
  ];
  if (scarf)
    p.push(
      path("M10 114Q17 98 19 76C20 66 20 57 21 47C23 21 38 10 60 10C84 10 99 30 98 56Q98 88 111 112Q80 127 49 116Q22 110 10 114", cloth),
    );
  if (!covered) p.push(hairBehind(config.hair, hair));
  p.push(
    path("M4 126Q11 99 45 94H74Q108 98 116 126Z", shirt),
    path("M47 92L50 74H70L73 92Q72 105 60 105Q48 104 47 92Z", skin),
    path("M49 78L70 78L71 88Q58 95 48 86Z", "#350c223d"),
    path("M7 122Q9 99 46 92Q50 102 60 102Q72 102 74 92Q104 96 115 122Z", shirt),
    line("M43 94Q48 107 60 107Q74 107 77 94", "#00000030", 3),
  );
  if (!scarf) p.push(dot(33, 58, 8, skin), dot(87, 58, 8, skin), line("M29 57Q31 54 34 60M91 57Q89 54 86 60", "#57211a66"));
  p.push(path(`M34 58C30 31 43 23 60 23C77 23 90 31 86 58${jaw}Z`, skin));
  if (config.hair !== "none") {
    if (!covered) p.push(path(HAIR_FRONT[config.hair], hair));
    if (!covered && config.hair === "short") p.push(line("M42 25Q49 22 58 22M40 30Q54 33 67 26", "#ffffff35", 3));
    if (config.head === "cap") p.push(path("M32 39L35 57L39 40Q64 34 81 40L85 57L89 39Z", hair));
  }
  p.push(headwear(config, cloth, jaw));
  if (config.brows !== "none") p.push(line(BROWS[config.brows], hair, config.brows === "thick" ? 4.5 : 3));
  p.push(personEyesMarkup(config), line("M60 56L57 63Q59 65 62 64", "#6b261980", 1.8));
  const blush = config.extra === "blush" ? "#f07a7a99" : "#d6483545";
  p.push(dot(42, 65, 4.4, blush), dot(78, 65, 4.4, blush));
  if (config.extra === "freckles") p.push(line("M40 63h.1m3 2h.1m3 -3h.1M74 63h.1m3 2h.1m3 -3h.1", "#68281c99"));
  if (config.extra === "mole") p.push(dot(75, 67, 1.5, mixColor(skin, 0.45)));
  if (config.extra === "earrings" && !scarf) p.push(dot(31, 66, 3, "#f8cb4f"), dot(88, 66, 3, "#f8cb4f"));
  p.push(beardMarkup(config, hair, jaw), personMouthMarkup(config), personGlassesMarkup(config), "</g>");
  return svg(p, crop === "thumbnail" ? AVATAR_CROPS.personThumbnail : AVATAR_CROPS[crop]);
}

const SCREEN = "#1f2430";
const LIGHT = "#fbbf24";
const GLOW = "#7dd3fc";

/** Lines on a robot: light on dark bodies, dark on light ones. */
export const robotLineColor = (color: RobotAvatar["color"]): string =>
  relativeLuminance(ROBOT_BODY_COLORS[color]) < 0.2 ? "#f8fafc" : SCREEN;

export function renderRobotAvatar(config: RobotAvatar, crop: AvatarCrop = "full"): string {
  const body = ROBOT_BODY_COLORS[config.color];
  const shade = mixColor(body, 0.2);
  const line = robotLineColor(config.color);
  const heads: Record<RobotAvatar["head"], { top: number; shape: string }> = {
    square: { top: 22, shape: `<rect x="22" y="22" width="52" height="44" rx="12" fill="${body}"/>` },
    round: { top: 19, shape: `<circle cx="48" cy="44" r="25" fill="${body}"/>` },
    capsule: { top: 26, shape: `<rect x="20" y="26" width="56" height="38" rx="19" fill="${body}"/>` },
    tv: {
      top: 20,
      shape: `<rect x="24" y="20" width="48" height="46" rx="7" fill="${body}"/><rect x="28" y="24" width="40" height="38" rx="5" fill="${mixColor(body, 0.08, true)}"/>`,
    },
  };
  const { top, shape } = heads[config.head];
  const p: string[] = [`<rect width="96" height="96" fill="${BACKGROUND_COLORS[config.bg].background}"/>`];

  if (config.antenna === "ball")
    p.push(
      `<path d="M48 ${top + 2}V${top - 8}" stroke="${shade}" stroke-width="3" stroke-linecap="round"/><circle cx="48" cy="${top - 11}" r="4.2" fill="${LIGHT}"/>`,
    );
  if (config.antenna === "double")
    p.push(
      `<path d="M40 ${top + 3}L34 ${top - 7}M56 ${top + 3}L62 ${top - 7}" stroke="${shade}" stroke-width="3" stroke-linecap="round"/><circle cx="33" cy="${top - 9}" r="3.2" fill="${LIGHT}"/><circle cx="63" cy="${top - 9}" r="3.2" fill="${LIGHT}"/>`,
    );
  if (config.antenna === "dish")
    p.push(
      `<path d="M48 ${top + 2}V${top - 5}" stroke="${shade}" stroke-width="3"/><path d="M38 ${top - 5}Q48 ${top - 17} 58 ${top - 5}Z" fill="${shade}"/>`,
    );

  p.push(
    `<rect x="42" y="60" width="12" height="16" rx="3" fill="${shade}"/><rect x="16" y="74" width="64" height="34" rx="14" fill="${body}"/>`,
  );
  if (config.body === "panel") p.push(`<rect x="34" y="81" width="28" height="13" rx="4" fill="${shade}"/>`);
  if (config.body === "light") p.push(`<circle cx="48" cy="87" r="5" fill="${LIGHT}"/>`);
  if (config.body === "buttons") for (const x of [40, 48, 56]) p.push(`<circle cx="${x}" cy="86" r="2.6" fill="${shade}"/>`);

  const earX = config.head === "round" ? 19 : config.head === "capsule" ? 14 : 16;
  p.push(
    `<rect x="${earX}" y="37" width="8" height="14" rx="3" fill="${shade}"/><rect x="${88 - earX}" y="37" width="8" height="14" rx="3" fill="${shade}"/>`,
  );
  p.push(shape);

  const roundEye = (x: number) => `<circle cx="${x}" cy="42" r="6.5" fill="#ffffff"/><circle cx="${x}" cy="42" r="2.9" fill="${SCREEN}"/>`;
  if (config.eyes === "round") p.push(roundEye(38) + roundEye(58));
  if (config.eyes === "visor")
    p.push(
      `<rect x="28" y="36" width="40" height="13" rx="6.5" fill="${SCREEN}"/><rect x="33" y="40.8" width="30" height="3.6" rx="1.8" fill="${GLOW}"/>`,
    );
  if (config.eyes === "pixel")
    p.push(
      `<rect x="29" y="33" width="38" height="19" rx="6" fill="${SCREEN}"/><rect x="35.5" y="39" width="5.5" height="6.5" rx="1" fill="${GLOW}"/><rect x="55" y="39" width="5.5" height="6.5" rx="1" fill="${GLOW}"/>`,
    );
  if (config.eyes === "cyclops") p.push(`<circle cx="48" cy="42" r="9" fill="#ffffff"/><circle cx="48" cy="42" r="4" fill="${SCREEN}"/>`);
  if (config.eyes === "happy")
    p.push(`<path d="M33 44Q38 38 43 44M53 44Q58 38 63 44" fill="none" stroke="${line}" stroke-width="2.8" stroke-linecap="round"/>`);

  if (config.mouth === "grill")
    p.push(
      `<rect x="38" y="54" width="20" height="7" rx="2.5" fill="${SCREEN}"${line === SCREEN ? "" : ` stroke="${line}" stroke-width="1.2"`}/><path d="M43 55.5V59.5M48 55.5V59.5M53 55.5V59.5" stroke="${body}" stroke-width="1.6" stroke-linecap="round"/>`,
    );
  if (config.mouth === "smile")
    p.push(`<path d="M40 54.5Q48 61.5 56 54.5" fill="none" stroke="${line}" stroke-width="2.8" stroke-linecap="round"/>`);
  if (config.mouth === "led") for (const x of [40.5, 45.5, 50.5, 55.5]) p.push(`<circle cx="${x}" cy="57" r="2" fill="${LIGHT}"/>`);
  if (config.mouth === "line") p.push(`<path d="M41 57H55" stroke="${line}" stroke-width="2.8" stroke-linecap="round"/>`);

  return svg(p, crop === "full" ? AVATAR_CROPS.full : AVATAR_CROPS.robotThumbnail);
}

/** Renders any stored built avatar, whole or as the head crop a picker uses for option thumbnails. */
export const renderAvatarSvg = (config: AvatarConfig, crop: AvatarCrop = "full"): string =>
  config.kind === "person" ? renderPersonAvatar(config, crop) : renderRobotAvatar(config, crop);
