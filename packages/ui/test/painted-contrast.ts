import type { Page } from "playwright";

type Sample = {
  name: string;
  selector: string;
  property?: "color" | "backgroundColor" | "borderBottomColor" | "borderTopColor";
  ground: string;
  outside?: boolean;
};

/** Contrast against the actual painted ground, including a gradient behind it and the theme. */
export const paintedContrast = async (page: Page, samples: Sample[]): Promise<Record<string, number>> => {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, samples }) => {
      const bitmap = new Image();
      bitmap.src = `data:image/png;base64,${png}`;
      await bitmap.decode();
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const pixels = canvas.getContext("2d")!;
      pixels.drawImage(bitmap, 0, 0);
      const probe = document.createElement("canvas").getContext("2d")!;
      const luminance = (channels: number[]) =>
        channels
          .map((value) => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          })
          .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
      return Object.fromEntries(
        samples.map((sample) => {
          const element = document.querySelector(sample.selector);
          const ground = document.querySelector(sample.ground);
          if (!element || !ground) throw new Error(`Missing contrast sample: ${sample.name}`);
          const style = getComputedStyle(element);
          // a border that is not drawn stands out from nothing, whatever its colour says
          const side = sample.property === "borderTopColor" ? "Top" : sample.property === "borderBottomColor" ? "Bottom" : undefined;
          if (side && (style[`border${side}Style`] === "none" || parseFloat(style[`border${side}Width`]) === 0)) return [sample.name, 1];
          const box = ground.getBoundingClientRect();
          const x = (sample.outside ? box.left - 2 : box.left + 3) * devicePixelRatio;
          const y = (sample.property === "borderBottomColor" ? box.bottom - 1 : box.top + box.height / 2) * devicePixelRatio;
          if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) throw new Error(`Contrast sample off screen: ${sample.name}`);
          const background = [...pixels.getImageData(Math.floor(x), Math.floor(y), 1, 1).data].slice(0, 3);
          probe.clearRect(0, 0, 1, 1);
          probe.fillStyle = style[sample.property ?? "color"];
          probe.fillRect(0, 0, 1, 1);
          const rgba = [...probe.getImageData(0, 0, 1, 1).data];
          const alpha = rgba[3]! / 255;
          const foreground = rgba.slice(0, 3).map((value, index) => value * alpha + background[index]! * (1 - alpha));
          const a = luminance(foreground),
            b = luminance(background);
          return [sample.name, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)];
        }),
      );
    },
    { png, samples },
  );
};
