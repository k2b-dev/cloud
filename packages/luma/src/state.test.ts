import { describe, expect, test } from "bun:test";
import { LumaError } from "./error";
import { type EditState, initialState, readState } from "./state";

const full: EditState = {
  ...initialState(),
  crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
  aspect: { width: 16, height: 9 },
  rotation: 270,
  straighten: -3.4,
  flipY: true,
  adjustments: { brightness: 1.2, contrast: 0.9, saturation: 1.1, warmth: -0.2, vignette: 0.3, grain: 0.4 },
  look: "faded",
  lookStrength: 0.7,
  marks: [
    {
      id: 1,
      tool: "pen",
      color: "red",
      width: 4,
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.3 },
      ],
      hidden: true,
    },
    { id: 2, tool: "text", color: "#fff", width: 40, points: [{ x: 0.5, y: 0.5 }], text: "“Grüße” \n 🎞", font: "serif" },
    {
      id: 4,
      tool: "shape",
      shape: "star",
      top: 90,
      color: null,
      fill: "blue",
      width: 4,
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.3 },
      ],
    },
  ],
  redactions: [
    {
      id: 3,
      tool: "redact",
      points: [
        { x: 0.3, y: 0.3 },
        { x: 0.4, y: 0.4 },
      ],
    },
  ],
};
const codeOf = (value: unknown) => {
  try {
    readState(value);
    return "no error";
  } catch (error) {
    return error instanceof LumaError ? error.code : String(error);
  }
};

describe("the editing state as plain data", () => {
  test("every kind of edit survives JSON", () => {
    expect(readState(JSON.parse(JSON.stringify(initialState())))).toEqual(initialState());
    expect(readState(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });

  test("numbers outside of their range move to its end", () => {
    const read = readState({
      ...full,
      straighten: 90,
      crop: { x: 0.9, y: -1, width: 0.5, height: 3 },
      adjustments: { brightness: 9, contrast: -1, saturation: 3, warmth: -4, vignette: 2, grain: -1 },
      lookStrength: 7,
    });
    expect(read.straighten).toBe(45);
    expect(read.crop).toEqual({ x: 0.5, y: 0, width: 0.5, height: 1 });
    expect(read.adjustments).toEqual({ brightness: 2, contrast: 0, saturation: 2, warmth: -1, vignette: 1, grain: 0 });
    expect(read.lookStrength).toBe(1);
  });

  test("nothing that a redaction cannot have gets into the state", () => {
    const [redaction] = readState({
      ...full,
      redactions: [
        {
          ...full.redactions[0],
          hidden: true,
          color: "transparent",
          opacity: 0,
          points: [
            { x: 1e300, y: 0 },
            { x: -1e300, y: 1 },
          ],
        },
      ],
    }).redactions;
    expect(redaction).toEqual({
      id: 3,
      tool: "redact",
      points: [
        { x: 2, y: 0 },
        { x: -1, y: 1 },
      ],
    });
  });

  test("anything else is an error", () => {
    const broken: unknown[] = [
      undefined,
      null,
      "state",
      [],
      {},
      { ...full, rotation: 45 },
      { ...full, straighten: Number.NaN },
      { ...full, straighten: "7" },
      { ...full, look: "neon" },
      { ...full, flipX: 1 },
      { ...full, aspect: { width: 0, height: 1 } },
      { ...full, crop: { x: 0, y: 0, width: 0, height: 1 } },
      { ...full, adjustments: { ...full.adjustments, grain: null } },
      { ...full, marks: undefined },
      { ...full, marks: [{ ...full.marks[0], points: [] }] },
      { ...full, marks: [{ ...full.marks[0], tool: "redact" }] },
      { ...full, marks: [{ ...full.marks[1], text: undefined }] },
      { ...full, marks: [{ ...full.marks[1], font: "Arial" }] },
      { ...full, marks: [{ ...full.marks[1], color: null }] },
      { ...full, marks: [{ ...full.marks[2], shape: "cube" }] },
      { ...full, marks: [{ ...full.marks[2], top: 45 }] },
      // Nobody would see a shape without a line and without a fill.
      { ...full, marks: [{ ...full.marks[2], fill: null }] },
      { ...full, redactions: [{ ...full.redactions[0], points: [{ x: 0, y: 0 }] }] },
      {
        ...full,
        redactions: [
          {
            ...full.redactions[0],
            points: [
              { x: null, y: 0 },
              { x: 1, y: 1 },
            ],
          },
        ],
      },
    ];
    for (const value of broken) expect(codeOf(value), JSON.stringify(value)).toBe("invalid-state");
    expect(codeOf(full)).toBe("no error");
  });
});
