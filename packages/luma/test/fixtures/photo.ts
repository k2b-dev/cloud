/**
 * Calculates `photo.jpg`: glossy pebbles in many layers, with the dark tones, fine edges and noise of a camera picture.
 * No part of it comes from a photo. FFmpeg softens the hard edges as a lens does. To write the file again, run this in its
 * folder:
 *
 *   bun photo.ts | ffmpeg -f rawvideo -pix_fmt rgb24 -s 1600x1067 -i - -vf gblur=0.7 -pix_fmt yuvj420p -q:v 3 -map_metadata -1 -y photo.jpg
 */
const width = 1600;
const height = 1067;
let seed = 6764;
/** 0 to 1, always the same sequence. */
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const pixels = new Uint8Array(width * height * 3);

for (let pebble = 0; pebble < 9000; pebble++) {
  const [centerX, centerY] = [random() * width, random() * height];
  const long = 14 + 22 * random();
  const short = long * (0.5 + 0.3 * random());
  const angle = random() * Math.PI;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  // Later pebbles lie higher and get more light. Some are brown, some are gray, a few are blue.
  const light = (0.35 + 0.65 * (pebble / 9000)) * (0.6 + 0.6 * random());
  const kind = random();
  const color = kind < 0.5 ? [112, 82, 60] : kind < 0.93 ? [92, 90, 88] : [52, 84, 126];
  for (let y = Math.max(0, Math.ceil(centerY - long)); y < Math.min(height, centerY + long); y++)
    for (let x = Math.max(0, Math.ceil(centerX - long)); x < Math.min(width, centerX + long); x++) {
      const along = ((x - centerX) * cos + (y - centerY) * sin) / long;
      const across = ((y - centerY) * cos - (x - centerX) * sin) / short;
      const up = 1 - along * along - across * across;
      if (up <= 0) continue;
      // The surface points to `right`, `down` and to the viewer. The lamp stands at the top left.
      const right = along * cos - across * sin;
      const down = along * sin + across * cos;
      const facing = Math.max(0, (Math.sqrt(up) * 1.2 - right - down) / 1.86);
      const gloss = 150 * facing ** 12;
      const noise = (random() - 0.5) * 9;
      for (const channel of [0, 1, 2])
        pixels[(y * width + x) * 3 + channel] = Math.max(0, Math.min(255, light * (color[channel]! * (0.12 + facing) + gloss) + noise));
    }
}
await Bun.write(Bun.stdout, pixels);
