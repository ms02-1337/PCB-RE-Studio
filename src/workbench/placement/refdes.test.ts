import { it, expect } from "vitest";
import { duplicateRefdes, nextRefdes, refdesIsDuplicated, refdesNumber } from "./refdes";

const components = [{ refdes: "R1" }, { refdes: "R2" }, { refdes: "R10" }, { refdes: "U1" }, { refdes: "TP3" }];

it("assigns prefix + max + 1 without refilling gaps", () => {
  expect(nextRefdes("R", components)).toBe("R11");
  expect(nextRefdes("U", components)).toBe("U2");
  expect(nextRefdes("C", components)).toBe("C1");
  expect(nextRefdes("TP", components)).toBe("TP4");
});

it("does not confuse prefixes that prefix each other", () => {
  const mixed = [{ refdes: "R1" }, { refdes: "R2" }, { refdes: "RV10" }];
  expect(nextRefdes("R", mixed)).toBe("R3");
  expect(nextRefdes("RV", mixed)).toBe("RV11");
});

it("parses numeric suffixes only", () => {
  expect(refdesNumber("R", "R12")).toBe(12);
  expect(refdesNumber("R", "RV12")).toBeNull();
  expect(refdesNumber("R", "R")).toBeNull();
  expect(refdesNumber("TP", "TP9")).toBe(9);
});

it("flags duplicated refdes within one mapping tab", () => {
  const dup = [{ refdes: "R1" }, { refdes: "R1" }, { refdes: "U2" }];
  expect([...duplicateRefdes(dup)]).toEqual(["R1"]);
  expect(refdesIsDuplicated(dup, "R1")).toBe(true);
  expect(refdesIsDuplicated(dup, "U2")).toBe(false);
  expect(duplicateRefdes([{ refdes: "R1" }, { refdes: "R2" }]).size).toBe(0);
  // Tab scope: the same ID on two tabs is one part in two photos, not a
  // conflict; twice within one tab still collides.
  expect(duplicateRefdes([
    { refdes: "R1", mappingTabId: "t1" },
    { refdes: "R1", mappingTabId: "t2" },
  ]).size).toBe(0);
  expect([...duplicateRefdes([
    { refdes: "R1", mappingTabId: "t1" },
    { refdes: "R1", mappingTabId: "t2" },
    { refdes: "R1", mappingTabId: "t1" },
  ])]).toEqual(["R1"]);
  // Unassigned-tab markings only collide among themselves.
  expect(duplicateRefdes([
    { refdes: "R1", mappingTabId: "t1" },
    { refdes: "R1" },
  ]).size).toBe(0);
});

it("excludes blank refdes values - blanks are the validator's separate rule", () => {
  expect(duplicateRefdes([{ refdes: "" }, { refdes: "" }, { refdes: "  " }]).size).toBe(0);
  expect(refdesIsDuplicated([{ refdes: "" }, { refdes: "" }], "")).toBe(false);
});
