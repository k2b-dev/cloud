import { clamp, lerp, nth } from "./math";

type Sound =
  | "go"
  | "jump"
  | "land"
  | "side"
  | "duck"
  | "lamp"
  | "near"
  | "saved"
  | "plop"
  | "slow"
  | "right"
  | "wrong"
  | "battery"
  | "spring"
  | "jet"
  | "hop"
  | "smash"
  | "warn"
  | "end"
  | "fall"
  | "tick"
  | "record"
  | "task"
  | "find"
  | "mile"
  | "pop"
  | "tock"
  | "wake"
  | "gust"
  | "crunch"
  | "burst"
  | "honk"
  | "quack"
  | "spell";
/**
 * Soft tones from one scale of five notes, so whatever sounds at the same time fits together. There is no audio
 * context until `on()`, and `on()` only follows a key press or a click.
 */
export const band = () => {
  /** Made at the first `on()`: the context, the way out, one second of noise, and the air rushing by. */
  type Air = { q: BiquadFilterNode; g: GainNode; s: AudioBufferSourceNode };
  type Device = { a: AudioContext; out: GainNode; hiss: AudioBuffer; wind: Air };
  let device: Device | null = null,
    live = false,
    windNow = 0,
    lampAt = -1,
    spellAt = -1;
  const pitch = (n: number) => 220 * 2 ** (nth([0, 2, 4, 7, 9], ((n % 5) + 5) % 5) / 12 + Math.floor(n / 5));
  type Tone = { to?: number; late?: number; type?: OscillatorType; soft?: number; curve?: Float32Array<ArrayBuffer> };
  /** One tone: it glides from `f` to `to`, swells for a moment and fades. */
  function ring(f: number, long: number, loud: number, { to = f, late = 0, type = "sine", soft = 0.008, curve }: Tone = {}) {
    if (!live || !device) return;
    const { a, out } = device,
      t = a.currentTime + late,
      o = a.createOscillator(),
      g = a.createGain();
    o.type = type;
    if (curve) o.frequency.setValueCurveAtTime(curve, t, long);
    else {
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(to, t + long);
    }
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + soft);
    g.gain.exponentialRampToValueAtTime(0.0001, t + long);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + long + 0.02);
  }
  const source = ({ a, out, hiss }: Omit<Device, "wind">, filter: BiquadFilterType, f: number): Air => {
    const s = a.createBufferSource(),
      q = a.createBiquadFilter(),
      g = a.createGain();
    s.buffer = hiss;
    s.loop = true;
    q.type = filter;
    q.frequency.value = f;
    g.gain.value = 0;
    s.connect(q).connect(g).connect(out);
    s.start(0, Math.random());
    return { s, q, g };
  };
  /** A breath of air that moves from one colour to another. */
  function breath(f: number, to: number, long: number, loud: number) {
    if (!live || !device) return;
    const t = device.a.currentTime,
      { s, q, g } = source(device, "bandpass", f);
    q.Q.value = 1.3;
    q.frequency.setValueAtTime(f, t);
    q.frequency.exponentialRampToValueAtTime(to, t + long);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + long * 0.3);
    g.gain.linearRampToValueAtTime(0, t + long);
    s.stop(t + long + 0.02);
  }
  const run = (notes: readonly number[], gap: number, long: number, loud: number, type?: OscillatorType) =>
    notes.forEach((n, i) => ring(pitch(n), long, loud, { late: i * gap, type }));
  const bell = (n: number, loud: number, late = 0) => {
    ring(pitch(n), 0.34, loud, { late, soft: 0.014 });
    ring(pitch(n) * 2, 0.14, loud * 0.12, { late, soft: 0.014 });
  };
  const boing = (f: number, loud: number) =>
    ring(f, 0.42, loud, {
      curve: Float32Array.from({ length: 48 }, (_, i) => f * (1 + 0.5 * (i / 47)) * (1 + 0.24 * Math.exp(-i / 16) * Math.sin(i * 0.9))),
      type: "triangle",
    });
  const PLAY: Record<Sound, (v: number) => void> = {
    go: () => {
      bell(3, 0.12);
      bell(5, 0.12, 0.09);
      bell(7, 0.13, 0.18);
    },
    jump: () => ring(300, 0.17, 0.12, { to: 610, type: "triangle", soft: 0.015 }),
    land: (hard: number) => {
      ring(150, 0.11, 0.09 + 0.1 * hard, { to: 62 });
      breath(420, 180, 0.09, 0.05 + 0.06 * hard);
    },
    side: (s: number) => {
      breath(s < 0 ? 600 : 700, 1150, 0.12, 0.12);
      ring(s < 0 ? pitch(4) : pitch(5), 0.07, 0.03);
    },
    duck: () => breath(900, 320, 0.16, 0.09),
    /** Comes most often, so it is the quietest: low, soft and short. It climbs three steps, stays there and steps back. */
    lamp(chain: number) {
      const now = device?.a.currentTime ?? 0;
      if (now - lampAt < 0.09) return;
      lampAt = now;
      ring(pitch(1 + Math.min(chain, 4)), 0.13, lerp(0.075, 0.042, clamp((chain - 4) / 16, 0, 1)), { soft: 0.02 });
    },
    near: () => {
      bell(5, 0.12);
      bell(8, 0.12, 0.07);
      breath(900, 2100, 0.16, 0.07);
    },
    saved: () => {
      ring(190, 0.16, 0.16, { to: 70, type: "triangle" });
      run([3, 5, 7], 0.08, 0.34, 0.1, "triangle");
    },
    plop: () => {
      ring(760, 0.08, 0.14, { to: 170, type: "triangle", soft: 0.004 });
      breath(1500, 600, 0.06, 0.1);
    },
    slow: () => {
      ring(pitch(5), 0.7, 0.1, { to: pitch(0), type: "triangle", soft: 0.06 });
      breath(700, 160, 0.6, 0.07);
    },
    right: () => {
      bell(5, 0.1);
      bell(7, 0.11, 0.08);
    },
    wrong: () => ring(pitch(0), 0.14, 0.08, { to: pitch(0) * 0.94, type: "triangle" }),
    battery: () => {
      run([0, 2, 3, 5, 7], 0.055, 0.3, 0.09, "triangle");
      breath(300, 1700, 0.5, 0.1);
    },
    spring: () => {
      boing(240, 0.16);
      bell(7, 0.08, 0.16);
    },
    jet: () => {
      run([-2, 0, 3, 5], 0.07, 0.42, 0.1, "triangle");
      breath(200, 1300, 0.9, 0.2);
    },
    hop: () => boing(196, 0.13),
    smash: () => {
      ring(190, 0.16, 0.16, { to: 70, type: "triangle" });
      breath(1200, 420, 0.16, 0.14);
    },
    warn: () => ring(pitch(5), 0.12, 0.08, { type: "triangle" }),
    end: () => run([5, 3, 2], 0.07, 0.26, 0.07),
    fall: () => {
      ring(330, 0.55, 0.16, { to: 82, type: "triangle", soft: 0.012 });
      breath(900, 140, 0.4, 0.16);
    },
    /* Watch, umbrella, snowball, horn and magic hat. */
    tock: () => ring(pitch(6), 0.05, 0.05, { to: pitch(5), type: "triangle", soft: 0.003 }),
    wake: () => {
      ring(pitch(0), 0.45, 0.09, { to: pitch(5), type: "triangle", soft: 0.05 });
      breath(200, 900, 0.4, 0.06);
    },
    gust: () => {
      breath(420, 1500, 0.26, 0.2);
      ring(420, 0.16, 0.07, { to: 700, type: "triangle", soft: 0.02 });
    },
    crunch: (n: number) => {
      breath(700, 260, 0.13, 0.24);
      ring(pitch(Math.min(n, 9) - 2), 0.2, 0.09, { type: "triangle" });
    },
    burst: () => {
      breath(1300, 180, 0.4, 0.3);
      ring(210, 0.2, 0.12, { to: 80, type: "triangle" });
    },
    honk: () => {
      for (const f of [233, 294, 349]) ring(f, 0.46, 0.05, { to: f * 0.985, type: "sawtooth", soft: 0.02 });
    },
    quack: () => {
      for (const late of [0, 0.13]) ring(430, 0.1, 0.09, { to: 250, late, type: "sawtooth", soft: 0.006 });
    },
    spell() {
      const now = device?.a.currentTime ?? 0;
      if (now - spellAt < 0.12) return;
      spellAt = now;
      bell(8, 0.05);
      bell(10, 0.05, 0.06);
    },
    tick: (k: number) => ring(pitch(Math.floor(k * 5)), 0.05, 0.035),
    record: () => {
      run([0, 2, 3, 5, 7, 8], 0.1, 0.55, 0.09, "triangle");
      bell(5, 0.09, 0.64);
      bell(8, 0.08, 0.72);
      bell(10, 0.07, 0.8);
    },
    task: () => run([3, 5, 7], 0.09, 0.4, 0.08, "triangle"),
    find: () => {
      run([2, 3, 5, 7], 0.07, 0.42, 0.08);
      breath(500, 1500, 0.3, 0.05);
    },
    mile: () => {
      ring(pitch(-5), 0.7, 0.12, { soft: 0.02 });
      bell(3, 0.06, 0.05);
      bell(5, 0.06, 0.14);
    },
    pop: () => {
      ring(170, 0.22, 0.07, { to: 70 });
      breath(900, 300, 0.3, 0.05);
    },
  };
  const swell = ({ a, out }: Device, to: number) => {
    out.gain.cancelScheduledValues(a.currentTime);
    out.gain.setTargetAtTime(to, a.currentTime, 0.02);
  };
  const build = (): Device => {
    const a = new AudioContext(),
      out = a.createGain(),
      press = a.createDynamicsCompressor(),
      warm = a.createBiquadFilter(),
      hiss = a.createBuffer(1, a.sampleRate, a.sampleRate);
    out.gain.value = 0;
    warm.type = "lowpass";
    warm.frequency.value = 3600; // takes the edge off everything
    out.connect(warm).connect(press).connect(a.destination);
    const data = hiss.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return { a, out, hiss, wind: source({ a, out, hiss }, "lowpass", 620) };
  };
  /** A device may refuse at any time; the game then goes on without sound. */
  const quietly = (done: Promise<void>) => {
    done.catch(() => {});
  };
  return {
    on() {
      if (live) return;
      try {
        device ??= build();
      } catch {
        return;
      }
      quietly(device.a.resume());
      live = true;
      swell(device, 0.75);
    },
    off() {
      if (!live || !device) return;
      const { a, wind } = device;
      live = false;
      windNow = 0;
      swell(device, 0);
      wind.g.gain.setTargetAtTime(0, a.currentTime, 0.02);
      setTimeout(() => {
        if (!live && a.state === "running") quietly(a.suspend());
      }, 120);
    },
    /** The game is gone: the device gets its sound output back. */
    close() {
      live = false;
      if (device) quietly(device.a.close());
      device = null;
    },
    /** `v` is how hard it lands, to which side it goes, how long the chain of lamps is, or how far the number has counted. */
    play(name: Sound, v = 0) {
      if (live) PLAY[name](v);
    },
    /** The one lasting sound: air rushing by while something carries the robot. */
    wind(v: number) {
      if (!live || !device || v === windNow) return;
      windNow = v;
      device.wind.g.gain.setTargetAtTime(v, device.a.currentTime, 0.12);
    },
  };
};
