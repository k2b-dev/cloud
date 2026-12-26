/**
 * Where a test's own file server keeps its data: in memory, at most 256 MiB. On the disk of the runner every delete
 * waits until the disk has written it, so a disk that stalls ran a test into its time limit (#6799). A full volume
 * fails a test with "no space left on device".
 */
export const createMemoryVolume = (volume: string): string[] => [
  "volume",
  "create",
  "--opt",
  "type=tmpfs",
  "--opt",
  "device=tmpfs",
  "--opt",
  "o=size=256m",
  volume,
];

/**
 * Docker empties such a volume as soon as no running container mounts it. This container keeps it mounted and can set up
 * its folders with `docker exec`; remove it after the file server.
 */
export const holdMemoryVolume = (holder: string, volume: string): string[] => [
  "run",
  "-d",
  "--name",
  holder,
  "--network",
  "none",
  "-v",
  `${volume}:/data`,
  "debian:13-slim",
  "sleep",
  "infinity",
];
