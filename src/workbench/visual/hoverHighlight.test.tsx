import { afterEach, beforeEach, expect, it, vi, describe } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { createComponentEditor } from "../electrical/ComponentEditor";
import type { ComponentDefinition } from "../../bridge/kicad";
import type { OverlayVisibility } from "./model";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async (original) => ({ ...await original<object>(), assetRead: vi.fn(async () => new ArrayBuffer(0)) }));

/** Recording 2D context: method calls AND property assignments land in
 * `calls` so tests can assert stroke/fill colors, not just geometry. */
function recordingContext() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ctx = new Proxy(
    {},
    {
      get: (_, key) =>
        key === "measureText"
          ? () => ({ width: 100 })
          : (...args: unknown[]) => {
              calls.push({ method: String(key), args });
            },
      set: (_, key, value) => {
        calls.push({ method: String(key), args: [value] });
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}
/** True when the hover reticle ran: its signature is the white-filled
 * center dot. Committed unassigned copper also strokes white casings, so
 * a white stroke alone no longer identifies the cue. `restore` closes the
 * armed block like the real context. */
const reticlePainted = (calls: Array<{ method: string; args: unknown[] }>) => {
  let armed = false;
  for (const call of calls) {
    if (call.method === "fillStyle" && call.args[0] === "#ffffff") armed = true;
    else if (call.method === "restore") armed = false;
    else if (call.method === "fill" && armed) return true;
  }
  return false;
};
/** True when a thick white outline ran — the hovered-pad highlight.
 * Unassigned pads carry only a thin white border (1.5/px); the highlight
 * outline is 2.5/px. */
const thickWhiteOutline = (calls: Array<{ method: string; args: unknown[] }>) => {
  let color = "", width = 0;
  for (const call of calls) {
    if (call.method === "strokeStyle") color = String(call.args[0]);
    else if (call.method === "lineWidth") width = Number(call.args[0]);
    else if (call.method === "stroke" && color === "#ffffff" && width >= 2) return true;
  }
  return false;
};
const called = (calls: Array<{ method: string; args: unknown[] }>, method: string, ...args: unknown[]) =>
  calls.some((call) => call.method === method && args.every((arg, index) => call.args[index] === arg));

let store: ReturnType<typeof createPlacementStore>;
async function calibratedStore(pxPerMm: number) {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Hover",
    createdAt: "t",
    updatedAt: "t",
    types: SEED_TYPES,
    boards: [],
    components: [],
    assets: {},
  };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "test.pcbre" }), save: vi.fn() });
  await store.openProject("test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  store.visual.calibratePcb(pxPerMm);
}
beforeEach(() => {
  localStorage.clear(); // isolate the persisted copper placement defaults
});
afterEach(() => {
  cleanup();
  store.dispose();
  vi.restoreAllMocks();
});

describe("copper element hover", () => {
  let editor: CopperEditor;
  beforeEach(async () => {
    await calibratedStore(10);
    render(() => {
      editor = createCopperEditor(store, () => true, () => {}, () => {}, () => {});
      return <editor.Toolbar />;
    });
    // A trace (0,0)→(100,0) of width 4 and a via at (50,50), diameter 12.
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    editor.down({ x: 0, y: 0 }, 1, true, 0);
    editor.down({ x: 100, y: 0 }, 1, true, 0);
    editor.finish();
    fireEvent.click(screen.getByRole("button", { name: "Place via" }));
    editor.down({ x: 50, y: 50 }, 1, true, 0);
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    // Placing selects the placed element; click empty space to drop the
    // selection so the halo (suppressed while selected) can show.
    editor.down({ x: 400, y: 400 }, 1, true, 0);
  });

  it("shows a white circle with a center point on the trace under the cursor", () => {
    const trace = store.visual.activePcb()!.traces![0]!;
    editor.move({ x: 50, y: 0 }, 1, true);
    let { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(true);
    // Bead centered where the cursor crosses the track, sized to the trace.
    const radius = Math.max(trace.width / 2 + 3, 6);
    expect(called(calls, "arc", 50, 0, radius, 0, Math.PI * 2)).toBe(true);
    const pointRadius = Math.max(0.5, Math.min(2, radius * 0.3));
    expect(called(calls, "arc", 50, 0, pointRadius, 0, Math.PI * 2)).toBe(true);
    // No full-length white band: the only white fill is the center point itself.
    expect(calls.filter((c) => c.method === "fillStyle" && c.args[0] === "#ffffff")).toHaveLength(1);

    editor.move({ x: 400, y: 400 }, 1, true);
    ({ ctx, calls } = recordingContext());
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(false);
  });

  it("paints a white circle with a center point over the via under the cursor", () => {
    const via = store.visual.activePcb()!.vias![0]!;
    editor.move({ x: 50, y: 50 }, 1, true);
    const { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(true);
    expect(called(calls, "arc", via.x, via.y, via.diameter / 2, 0, Math.PI * 2)).toBe(true);
    const pointRadius = Math.max(0.5, Math.min(2, (via.diameter / 2) * 0.3));
    expect(called(calls, "arc", via.x, via.y, pointRadius, 0, Math.PI * 2)).toBe(true);
    // The center point is a filled white dot, not the whole circle.
    let armed = false;
    expect(
      calls.some((call) => {
        if (call.method === "fillStyle" && call.args[0] === "#ffffff") armed = true;
        else if (call.method === "restore") armed = false;
        return call.method === "fill" && armed;
      }),
    ).toBe(true);
  });

  it("clears the hover cue on Escape like the net hover", () => {
    editor.move({ x: 50, y: 0 }, 1, true);
    editor.key("Escape");
    const { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(false);
  });

  it("never halos a hidden overlay family", async () => {
    let traces = false;
    const visibility: OverlayVisibility = {
      isVisible: (kind) => (kind === "traces" ? traces : true),
      reveal: (kind) => {
        if (kind === "traces") traces = true;
      },
    };
    cleanup();
    await calibratedStore(10);
    render(() => {
      editor = createCopperEditor(store, () => true, () => {}, () => {}, () => {}, visibility);
      return <editor.Toolbar />;
    });
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    editor.down({ x: 0, y: 0 }, 1, true, 0);
    editor.down({ x: 100, y: 0 }, 1, true, 0);
    editor.finish();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    editor.down({ x: 400, y: 400 }, 1, true, 0); // deselect the placed trace
    traces = false;
    editor.move({ x: 50, y: 0 }, 1, true);
    const { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(false);
  });

  it("paints a white circle with a center point over a via when in trace mode and suppresses the unassigned placement preview", () => {
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    const via = store.visual.activePcb()!.vias![0]!;
    editor.move({ x: 50, y: 50 }, 1, true);
    const { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(true);
    expect(called(calls, "arc", via.x, via.y, via.diameter / 2, 0, Math.PI * 2)).toBe(true);
    const pointRadius = Math.max(0.5, Math.min(2, (via.diameter / 2) * 0.3));
    expect(called(calls, "arc", via.x, via.y, pointRadius, 0, Math.PI * 2)).toBe(true);
    // Suppresses the black unassigned placement preview disc (alpha 0.5);
    // the committed via's black annulus strokes at full alpha instead.
    const placementPreview = calls.some(
      (call) =>
        call.method === "fillStyle" &&
        call.args[0] === "#000000" &&
        calls.some((c) => c.method === "globalAlpha" && c.args[0] === 0.5),
    );
    expect(placementPreview).toBe(false);
  });

  it("paints a white circle with a center point over a trace when in trace mode", () => {
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    const trace = store.visual.activePcb()!.traces![0]!;
    editor.move({ x: 50, y: 0 }, 1, true);
    const { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(true);
    const radius = Math.max(trace.width / 2 + 3, 6);
    expect(called(calls, "arc", 50, 0, radius, 0, Math.PI * 2)).toBe(true);
    const pointRadius = Math.max(0.5, Math.min(2, radius * 0.3));
    expect(called(calls, "arc", 50, 0, pointRadius, 0, Math.PI * 2)).toBe(true);
  });

  it("paints the white reticle on top of an active draft trace when hovering a via", () => {
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    // Start drafting a trace from (200, 200)
    editor.down({ x: 200, y: 200 }, 1, true, 0);
    // Move to via at (50, 50)
    const via = store.visual.activePcb()!.vias![0]!;
    editor.move({ x: 50, y: 50 }, 1, true);
    const { ctx, calls } = recordingContext();
    editor.draw(ctx, 1);
    expect(reticlePainted(calls)).toBe(true);
    expect(called(calls, "arc", via.x, via.y, via.diameter / 2, 0, Math.PI * 2)).toBe(true);
  });
});

describe("component pad hover", () => {
  const definition: ComponentDefinition = {
    id: "d", name: "D", partName: "", value: "", referencePrefix: "U", pinMap: { "1": "1", "2": "2" },
    footprint: {
      id: "f", name: "F", source: "", raw: "", graphics: [], diagnostics: [],
      pads: [
        { number: "1", x: 0, y: 0, width: 2, height: 2, shape: "rect", rotation: 0, plated: false, layers: ["F.Cu"] },
        { number: "2", x: 10, y: 0, width: 2, height: 2, shape: "rect", rotation: 0, plated: false, layers: ["F.Cu"] },
      ],
    },
  };
  let copper: CopperEditor;
  let components: ReturnType<typeof createComponentEditor>;
  let placedId: string;
  beforeEach(async () => {
    await calibratedStore(1);
    render(() => {
      copper = createCopperEditor(store, () => true, () => {}, () => {}, () => {});
      components = createComponentEditor(
        store,
        () => store.visual.activePcb()!.layers[0],
        () => true,
        () => {},
        () => {},
      );
      return <copper.Toolbar />;
    });
    components.arm(definition);
    components.down({ x: 0, y: 0 });
    components.key("Escape");
    placedId = store.visual.activePcb()!.components![0]!.id;
  });

  it("reports the pad under the cursor and lights it in the component layer", () => {
    expect(copper.hoveredPad()).toBeNull();
    copper.move({ x: 0, y: 0 }, 1, true);
    expect(copper.hoveredPad()).toMatchObject({ componentId: placedId, terminal: "1", center: { x: 0, y: 0 } });
    copper.move({ x: 10, y: 0 }, 1, true);
    expect(copper.hoveredPad()).toMatchObject({ componentId: placedId, terminal: "2", center: { x: 10, y: 0 } });
    copper.move({ x: 5, y: 5 }, 1, true);
    expect(copper.hoveredPad()).toBeNull();
  });

  it("outlines the hovered pad white in the component editor draw pass", () => {
    const plain = recordingContext();
    components.draw(plain.ctx, 1);
    expect(thickWhiteOutline(plain.calls)).toBe(false);

    const hovered = recordingContext();
    components.draw(hovered.ctx, 1, undefined, undefined, undefined, {
      componentId: placedId,
      terminal: "1",
    });
    expect(thickWhiteOutline(hovered.calls)).toBe(true);
  });

  it("paints the bright white hover circle with center point over the hovered pad", () => {
    copper.move({ x: 0, y: 0 }, 1, true);
    const { ctx, calls } = recordingContext();
    copper.draw(ctx, 1);
    // 2×2 pad → circumscribed circle radius √2 around the pad center.
    expect(called(calls, "arc", 0, 0, Math.SQRT2, 0, Math.PI * 2)).toBe(true);
    const pointRadius = Math.max(0.5, Math.min(2, Math.SQRT2 * 0.3));
    expect(called(calls, "arc", 0, 0, pointRadius, 0, Math.PI * 2)).toBe(true);
    expect(reticlePainted(calls)).toBe(true);
  });

  it("paints the white hover circle with center point over the hovered pad when in trace mode", () => {
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    copper.move({ x: 0, y: 0 }, 1, true);
    const { ctx, calls } = recordingContext();
    copper.draw(ctx, 1);
    expect(called(calls, "arc", 0, 0, Math.SQRT2, 0, Math.PI * 2)).toBe(true);
    const pointRadius = Math.max(0.5, Math.min(2, Math.SQRT2 * 0.3));
    expect(called(calls, "arc", 0, 0, pointRadius, 0, Math.PI * 2)).toBe(true);
    expect(reticlePainted(calls)).toBe(true);
  });

  it("prioritizes component pad hover over an enclosing zone and renders reticle", () => {
    store.visual.activePcb()!.zones = [
      {
        id: "zone1",
        layerId: copper.layer(),
        points: [
          { x: -20, y: -20 },
          { x: 30, y: -20 },
          { x: 30, y: 30 },
          { x: -20, y: 30 },
        ],
        netId: "zoneNet",
      },
    ];

    // Hover over pad 1 (0, 0), which is inside zone1: pad takes priority over zone
    copper.move({ x: 0, y: 0 }, 1, true);
    expect(copper.hoveredPad()).toMatchObject({ componentId: placedId, terminal: "1" });
    expect(copper.hoveredElement()).toBeNull();

    // Hover over empty zone area (25, 25): zone highlights
    copper.move({ x: 25, y: 25 }, 1, true);
    expect(copper.hoveredPad()).toBeNull();
    expect(copper.hoveredElement()).toMatchObject({ id: "zone1" });
  });

  it("supports pass-based drawing for zones and foreground elements", () => {
    store.visual.activePcb()!.zones = [
      {
        id: "zone1",
        layerId: copper.layer(),
        points: [
          { x: -20, y: -20 },
          { x: 30, y: -20 },
          { x: 30, y: 30 },
          { x: -20, y: 30 },
        ],
        netId: "zoneNet",
      },
    ];
    copper.move({ x: 0, y: 0 }, 1, true);

    const zonesPass = recordingContext();
    copper.draw(zonesPass.ctx, 1, undefined, undefined, "zones");
    // Zones pass draws polygon points (-20,-20)
    expect(called(zonesPass.calls, "moveTo", -20, -20)).toBe(true);
    // Zones pass does NOT draw the foreground hover reticle
    expect(called(zonesPass.calls, "arc", 0, 0, Math.SQRT2, 0, Math.PI * 2)).toBe(false);

    const fgPass = recordingContext();
    copper.draw(fgPass.ctx, 1, undefined, undefined, "foreground");
    // Foreground pass draws the hover reticle
    expect(called(fgPass.calls, "arc", 0, 0, Math.SQRT2, 0, Math.PI * 2)).toBe(true);
    // Foreground pass does NOT draw zone polygon points
    expect(called(fgPass.calls, "moveTo", -20, -20)).toBe(false);
  });
});
