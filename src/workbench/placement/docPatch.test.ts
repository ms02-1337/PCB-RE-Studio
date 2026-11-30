import { describe, expect, it } from "vitest";
import { apply, decodeFullDocument, diff, encodeFullDocument, PatchMismatchError } from "./docPatch";
import { cloneDocument, shareDocument } from "../documentMemory";
import { jsonEqual } from "../jsonEqual";
import { SEED_TYPES, type ProjectDoc } from "./projectDoc";
import type { ComponentDefinition } from "../../bridge/kicad";

function marking(id: string, x: number) {
  return {
    id,
    boardId: "b1",
    refdes: `R${x}`,
    typeId: SEED_TYPES[0].id,
    shape: { rect: { x, y: 20, w: 10, h: 10 } },
    coordinateSpace: "scene" as const,
    mappingTabId: "t1",
    status: "identified" as const,
    locked: false,
  };
}

function bigDoc(count: number): ProjectDoc {
  return {
    schemaVersion: 1,
    name: "Big",
    createdAt: "2026-11-30T00:00:00Z",
    updatedAt: "2026-11-30T00:00:00Z",
    types: SEED_TYPES.map((type) => ({ ...type })),
    boards: [
      { id: "b1", name: "Top", assetHash: "h1", width: 1000, height: 800, sceneX: 0, sceneY: 0 },
    ],
    components: Array.from({ length: count }, (_, index) => marking(`c${index}`, index)),
    assets: {},
  };
}

function roundTrip(before: unknown, after: unknown) {
  const patch = diff(before, after);
  const wire = patch === undefined ? undefined : JSON.parse(JSON.stringify(patch));
  return { patch: wire, restored: apply(before, wire) };
}

describe("diff", () => {
  it("returns undefined for identical values and the value itself for replacements", () => {
    expect(diff(1, 1)).toBeUndefined();
    const shared = { a: 1 };
    expect(diff(shared, shared)).toBeUndefined();
    expect(diff({ a: 1 }, 7)).toBe(7);
    expect(diff([1], { a: 1 })).toEqual({ a: 1 });
  });

  it("describes changed, added and removed keys; undefined counts as absent", () => {
    expect(diff({ a: 1, b: 2, c: 3 }, { a: 1, b: 5, d: 4 })).toEqual({
      $patch: true,
      set: { b: 5, d: 4 },
      remove: ["c"],
    });
    // Clearing an optional field (undefined) is a removal, like in JSON.
    expect(diff({ a: 1, image: "x" }, { a: 1, image: undefined })).toEqual({
      $patch: true,
      remove: ["image"],
    });
    // An own undefined key on either side changes nothing.
    expect(diff({ a: 1, image: undefined }, { a: 1 })).toBeUndefined();
    expect(diff({ a: 1 }, { a: 1, image: undefined })).toBeUndefined();
  });

  it("patches arrays positionally and records growth and shrinkage", () => {
    expect(diff([1, 2, 3], [1, 9, 3, 4])).toEqual({ $patch: true, set: { 1: 9, 3: 4 }, length: 4 });
    expect(diff([1, 2, 3], [1, 2])).toEqual({ $patch: true, set: {}, length: 2 });
    expect(diff([1, { a: 1 }], [1, { a: 1 }])).toBeUndefined();
  });

  it("descends into changed branches only, so shared subtrees never travel", () => {
    const shared = { deep: { deeper: [1, 2, 3] } };
    const before = { kept: shared, list: [shared, { x: 1 }] };
    const after = { kept: shared, list: [shared, { x: 2 }] };
    const expected = {
      $patch: true,
      set: { list: { $patch: true, set: { 1: { $patch: true, set: { x: 2 } } }, length: 2 } },
    };
    expect(diff(before, after)).toEqual(expected);
  });
});

describe("apply", () => {
  it("round-trips edits of every kind through JSON", () => {
    const before = { a: 1, list: [1, 2, 3], nested: { x: 1, y: [1] } };
    const after = { a: "z", list: [1, 7], nested: { x: 2 }, extra: true };
    const { restored } = roundTrip(before, after);
    expect(restored).toEqual(after);
  });

  it("keeps unchanged subtrees by identity", () => {
    const kept = { big: new Array(1000).fill(1) };
    const before = { kept, other: 1 };
    const { restored } = roundTrip(before, { kept, other: 2 });
    expect((restored as { kept: unknown }).kept).toBe(kept);
    expect((restored as { other: number }).other).toBe(2);
  });

  it("removes keys and shortens arrays", () => {
    const { restored } = roundTrip({ a: 1, b: 2, list: [1, 2, 3] }, { a: 1, list: [1] });
    expect(restored).toEqual({ a: 1, list: [1] });
    expect("b" in (restored as object)).toBe(false);
  });

  it("passes replacement values through untouched and throws on a structural mismatch", () => {
    expect(apply({ a: 1 }, 5)).toBe(5);
    expect(apply({ a: { $patch: true } }, { $patch: true })).toEqual({ a: { $patch: true } });
    expect(() => apply(5, { $patch: true, set: { a: 1 } })).toThrow(PatchMismatchError);
    expect(() => apply([1], { $patch: true, set: { a: 1 } })).toThrow(PatchMismatchError);
    expect(() => apply({ a: 1 }, { $patch: true, set: { a: { $patch: true, set: { b: 2 } } } })).toThrow(PatchMismatchError);
    // An array patch may not index beyond the current length.
    expect(() => apply([1], { $patch: true, set: {}, length: 3 })).toThrow(PatchMismatchError);
  });
});

describe("documents", () => {
  it("yields a sub-kilobyte patch for one edit in a 20,000-marking project", () => {
    const before = bigDoc(20_000);
    const after = cloneDocument(before);
    const target = after.components[19_999];
    target.shape = { rect: { x: 5, y: 5, w: 30, h: 30 } };
    const shared = shareDocument(before, after);
    const { patch, restored } = roundTrip(before, shared);
    expect(JSON.stringify(patch).length).toBeLessThan(1024);
    expect(jsonEqual(restored, shared)).toBe(true);
    // Everything but the edited marking is shared with the base; the edited
    // one is a fresh object carrying the change.
    expect((restored as ProjectDoc).components[0]).toBe(before.components[0]);
    expect((restored as ProjectDoc).components[19_998]).toBe(before.components[19_998]);
    expect((restored as ProjectDoc).components[19_999]).toEqual(shared.components[19_999]);
    expect((restored as ProjectDoc).components[19_999]).not.toBe(before.components[19_999]);
  });

  it("never carries a KiCad definition in a patch, and interns them in full documents", () => {
    const definition: ComponentDefinition = {
      id: "k1",
      name: "Resistor",
      partName: "R",
      value: "10k",
      referencePrefix: "R",
      footprint: { name: "R0603", pads: [] } as unknown as ComponentDefinition["footprint"],
      pinMap: {},
    };
    const other = { ...definition, value: "20k" };
    const pcb = (x: number) => ({
      id: "p1",
      name: "Top",
      images: [],
      copper: {},
      components: [
        { id: "v1", markingId: "c1", reference: "R1", value: "", partName: "", x, y: 0, rotation: 0, definition, terminals: [] },
        { id: "v2", markingId: "c2", reference: "R2", value: "", partName: "", x: 1, y: 1, rotation: 0, definition, terminals: [] },
        { id: "v3", reference: "R3", value: "", partName: "", x: 2, y: 2, rotation: 0, definition: other, terminals: [] },
      ],
    });
    const before = { ...bigDoc(2), visualEditor: { pcbs: [pcb(0)] } } as unknown as ProjectDoc;
    const after = cloneDocument(before);
    after.visualEditor!.pcbs[0].components![0].x = 42;
    const shared = shareDocument(before, after);
    const { patch, restored } = roundTrip(before, shared);
    const text = JSON.stringify(patch);
    expect(text).not.toContain("definition");
    expect(text).not.toContain("footprint");
    expect(jsonEqual(restored, shared)).toBe(true);

    // Whole documents intern each definition once and the decode re-shares it.
    const wire = JSON.parse(
      JSON.stringify(encodeFullDocument(before)),
    ) as { definitionSnapshots: Record<string, ComponentDefinition> };
    expect(Object.keys(wire.definitionSnapshots)).toHaveLength(2);
    expect(JSON.stringify(wire)).not.toContain('"definition":');
    const decoded = decodeFullDocument(wire);
    const components = decoded!.visualEditor!.pcbs[0].components!;
    expect(components[0].definition).toBe(components[1].definition);
    expect(components[0].definition).toEqual(definition);
    expect(components[2].definition).toEqual(other);
    expect("definitionSnapshots" in decoded!).toBe(false);
    expect("definitionKey" in components[0]).toBe(false);
    expect(decodeFullDocument(null)).toBeNull();
  });
});
