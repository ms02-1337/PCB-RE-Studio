import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { createCopperEditor } from "./CopperEditor";
import { createComponentEditor } from "../electrical/ComponentEditor";
import { drawFootprint } from "../electrical/domain";
import { drawViaBorder } from "./copperAppearance";
import { fixtureComponent } from "../electrical/testFixtures";
import type { ProjectDoc } from "../placement/projectDoc";

type Command = [string, ...number[]];
class RecordedPath {
  commands: Command[] = [];
  moveTo(...p: number[]) {
    this.commands.push(["moveTo", ...p]);
  }
  lineTo(...p: number[]) {
    this.commands.push(["lineTo", ...p]);
  }
  closePath() {
    this.commands.push(["closePath"]);
  }
}
function context() {
  let path: Command[] = [];
  const strokes: {
    color: string;
    width: number;
    cap: string;
    dash: number[];
    path: Command[];
  }[] = [];
  const fills: string[] = [];
  const state = {
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    globalAlpha: 1,
    dash: [] as number[],
  };
  const stack: (typeof state)[] = [];
  const methods = {
    save: () => stack.push({ ...state, dash: [...state.dash] }),
    restore: () => Object.assign(state, stack.pop()),
    beginPath: () => {
      path = [];
    },
    moveTo: (...p: number[]) => path.push(["moveTo", ...p]),
    lineTo: (...p: number[]) => path.push(["lineTo", ...p]),
    rect: (...p: number[]) => path.push(["rect", ...p]),
    arc: (...p: number[]) => path.push(["arc", ...p]),
    closePath: () => path.push(["closePath"]),
    stroke: (p?: RecordedPath) =>
      strokes.push({
        color: state.strokeStyle,
        width: state.lineWidth,
        cap: state.lineCap,
        dash: [...state.dash],
        path: [...(p?.commands ?? path)],
      }),
    fill: () => fills.push(state.fillStyle),
    setLineDash: (dash: number[]) => {
      state.dash = dash;
    },
    measureText: () => ({ width: 10 }),
    getTransform: undefined,
    canvas: undefined,
  };
  const ctx = new Proxy(state, {
    get: (target, key) =>
      key in methods
        ? methods[key as keyof typeof methods]
        : key in target
          ? target[key as keyof typeof state]
          : () => {},
    set: (target, key, value) => {
      Reflect.set(target, key, value);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, strokes, fills };
}
let store: ReturnType<typeof createPlacementStore> | undefined;
afterEach(() => {
  cleanup();
  store?.dispose();
  vi.unstubAllGlobals();
});
async function editors() {
  const c = fixtureComponent();
  c.x = 400;
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Outline test",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
    visualEditor: {
      activePcbId: "p",
      pcbs: [
        {
          id: "p",
          name: "PCB",
          layers: ["front", "back"],
          images: [],
          pxPerMm: 10,
          components: [c],
          nets: [
            { id: "signal", name: "Signal", color: "#2388cc" },
            { id: "ground", name: "Ground", color: "#8833cc" },
          ],
          traces: [
            {
              id: "t",
              layerId: "front",
              width: 10,
              netId: "signal",
              points: [
                { x: 0, y: 0 },
                { x: 100, y: 0 },
              ],
            },
          ],
          vias: [
            { id: "v", x: 50, y: 50, diameter: 20, drill: 10, netId: "signal" },
          ],
          zones: [
            {
              id: "z",
              layerId: "front",
              points: [
                { x: 200, y: 0 },
                { x: 250, y: 0 },
                { x: 250, y: 50 },
              ],
              netId: "signal",
            },
          ],
        },
      ],
    },
  };
  store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "test.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("test.pcbrew");
  let copper!: ReturnType<typeof createCopperEditor>;
  let components!: ReturnType<typeof createComponentEditor>;
  render(() => {
    copper = createCopperEditor(
      store!,
      () => true,
      () => {},
      () => {},
      () => {},
    );
    components = createComponentEditor(
      store!,
      () => "front",
      () => true,
      () => {},
    );
    return <></>;
  });
  return { copper, components };
}

it.each([0.25, 1, 4])(
  "keeps net-colored cores and thin external borders at zoom %s",
  async (scale) => {
    const { copper } = await editors();
    const { ctx, strokes } = context();
    const before = JSON.stringify(store!.doc());
    copper.draw(ctx, scale);
    const track = strokes.filter((s) =>
      s.path.some((p) => p[0] === "lineTo" && p[1] === 100),
    );
    expect(track).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ color: "#000000", width: 10 + 2 / scale, cap: "butt" }),
        expect.objectContaining({ color: "#2388cc", width: 10, cap: "round" }),
      ]),
    );
    const viaBorder = strokes.find(
      (s) =>
        s.color === "#000000" &&
        s.path.some(
          (p) => p[0] === "arc" && p[1] === 50 && p[2] === 50 && p[3] === 10,
        ),
    );
    expect(viaBorder?.width).toBe(1 / scale);
    expect(
      strokes.some(
        (s) =>
          s.color === "#000000" &&
          s.path.some(
            (p) => p[0] === "arc" && p[1] === 50 && p[2] === 50 && p[3] === 5,
          ),
      ),
    ).toBe(false);
    expect(JSON.stringify(store!.doc())).toBe(before);
  },
);

it.each([0.5, 1, 4])(
  "selects traces, vias and zones with solid yellow borders at zoom %s",
  async (scale) => {
    const { copper } = await editors();
    const { ctx, strokes } = context();
    copper.draw(ctx, scale, undefined, new Set(["t", "v", "z"]));
    expect(strokes).toContainEqual(
      expect.objectContaining({
        color: "#ffcd11",
        width: 10 + 4 / scale,
        cap: "round",
        dash: [],
      }),
    );
    expect(strokes).toContainEqual(
      expect.objectContaining({ color: "#2388cc", width: 10 }),
    );
    expect(
      strokes.some(
        (s) =>
          s.color === "#ffcd11" &&
          s.width === 2 / scale &&
          s.path.some((p) => p[0] === "arc" && p[3] === 10),
      ),
    ).toBe(true);
    expect(
      strokes.some(
        (s) =>
          s.color === "#ffcd11" &&
          s.width === 2 / scale &&
          s.dash.length === 0 &&
          s.path.some((p) => p[0] === "moveTo" && p[1] === 200),
      ),
    ).toBe(true);
  },
);

it("keeps unassigned selection outlines solid yellow without a competing white via halo", async () => {
  const { copper } = await editors();
  const pcb = store!.visual.activePcb()!;
  store!.visual.replaceCopper(pcb.id, {
    traces: pcb.traces!.map((t) => ({ ...t, netId: undefined })),
    vias: pcb.vias!.map((v) => ({ ...v, netId: undefined })),
    zones: pcb.zones!.map((z) => ({ ...z, netId: undefined })),
  });
  const { ctx, strokes } = context();
  copper.draw(ctx, 1, undefined, new Set(["t", "v", "z"]));
  expect(strokes.some((s) => s.color === "#ffffff")).toBe(false);
  expect(
    strokes
      .filter((s) => s.color === "#ffcd11")
      .every((s) => s.dash.length === 0),
  ).toBe(true);
  expect(
    strokes.some(
      (s) =>
        s.color === "#000000" &&
        s.width === 5 &&
        s.path.some((p) => p[0] === "arc" && p[3] === 7.5),
    ),
  ).toBe(true);
});

it.each([false, true])(
  "outlines pads consistently in cached-path mode %s",
  async (cached) => {
    vi.stubGlobal("Path2D", cached ? RecordedPath : undefined);
    const { components } = await editors();
    const normal = context();
    components.draw(normal.ctx, 2);
    expect(
      normal.strokes.some((s) => s.color === "#000000" && s.width === 1 / 20),
    ).toBe(true);
    expect(normal.fills).toContain("#2388cc");
    const selected = context();
    components.draw(selected.ctx, 2, undefined, new Set(["r1"]));
    expect(
      selected.strokes.some((s) => s.color === "#ffcd11" && s.width === 2 / 20),
    ).toBe(true);
    expect(selected.fills).toContain("#2388cc");
    const padOnly = context();
    components.draw(
      padOnly.ctx,
      2,
      undefined,
      undefined,
      undefined,
      undefined,
      new Set(["r1:1"]),
    );
    expect(padOnly.strokes.filter((s) => s.color === "#ffcd11")).toHaveLength(
      1,
    );
    const hovered = context();
    components.draw(hovered.ctx, 2, undefined, undefined, undefined, {
      componentId: "r1",
      terminal: "1",
    });
    expect(
      hovered.strokes.some(
        (s) => s.color === "#ffffff" && s.width === 2.5 / 20,
      ),
    ).toBe(true);
  },
);

it("keeps thin via rings and tiny pads net-colored under their selected borders", () => {
  const c = fixtureComponent();
  const { ctx, strokes, fills } = context();
  drawFootprint(
    ctx,
    c,
    1,
    "#ffcd11",
    undefined,
    false,
    () => "#2388cc",
    false,
    true,
    "front",
    { viewScale: 0.1, selected: true },
  );
  expect(strokes.every((s) => s.width <= 0.25)).toBe(true);
  expect(fills).toContain("#2388cc");
  const thinVia = context();
  drawViaBorder(
    thinVia.ctx,
    { x: 0, y: 0, diameter: 20, drill: 19.8 },
    1,
    true,
  );
  expect(thinVia.strokes[0].width).toBeCloseTo(0.1);
  expect(thinVia.strokes[0].path).toEqual([["arc", 0, 0, 10, 0, Math.PI * 2]]);
});

it("changes a netted trace border from black to white while hovered unless selected", async () => {
  const { copper } = await editors();
  copper.move({ x: 50, y: 0 }, 1, true);
  const hovered = context();
  copper.draw(hovered.ctx, 1);
  const track = hovered.strokes.filter((s) =>
    s.path.some((p) => p[0] === "lineTo" && p[1] === 100),
  );
  // Keeps existing net highlight (13) and changes border (12) from #000000 to #ffffff
  expect(track).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ color: "#ffffff", width: 13 }),
      expect.objectContaining({ color: "#ffffff", width: 12 }),
      expect.objectContaining({ color: "#2388cc", width: 10 }),
    ]),
  );
  expect(track.some((s) => s.color === "#000000")).toBe(false);

  // Selected hovered trace retains its yellow selection border.
  const selected = context();
  copper.draw(selected.ctx, 1, undefined, new Set(["t"]));
  const selectedTrack = selected.strokes.filter((s) =>
    s.path.some((p) => p[0] === "lineTo" && p[1] === 100),
  );
  expect(selectedTrack).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ color: "#ffcd11", width: 14 }),
      expect.objectContaining({ color: "#2388cc", width: 10 }),
    ]),
  );
  expect(selectedTrack.some((s) => s.color === "#ffffff")).toBe(false);
});

it("highlights all net member borders white consistently when hovering a via or trace", async () => {
  const { copper } = await editors();
  // Hover the via at (50, 50), which shares net "signal" with trace "t"
  copper.move({ x: 50, y: 50 }, 1, true);
  const { ctx, strokes } = context();
  copper.draw(ctx, 1);

  const track = strokes.filter((s) =>
    s.path.some((p) => p[0] === "lineTo" && p[1] === 100),
  );
  expect(track).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ color: "#ffffff", width: 12 }),
      expect.objectContaining({ color: "#2388cc", width: 10 }),
    ]),
  );
  expect(track.some((s) => s.color === "#000000")).toBe(false);

  const viaBorders = strokes.filter(
    (s) =>
      s.path.some(
        (p) => p[0] === "arc" && p[1] === 50 && p[2] === 50 && p[3] === 10,
      ),
  );
  expect(viaBorders.some((s) => s.color === "#ffffff" && s.width === 1)).toBe(true);
  expect(viaBorders.some((s) => s.color === "#000000")).toBe(false);
});
