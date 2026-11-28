import { expect, it } from "vitest";
import { jsonEqual } from "./jsonEqual";
it("compares document values independently of key order and omitted optional fields", () => {
  expect(
    jsonEqual({ a: [1, { b: true }], c: undefined }, { a: [1, { b: true }] }),
  ).toBe(true);
  expect(jsonEqual({ a: 1, b: null }, { b: null, a: 1 })).toBe(true);
  expect(jsonEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  expect(jsonEqual({ a: null }, { a: undefined })).toBe(false);
  expect(jsonEqual({ a: {} }, { a: [] })).toBe(false);
});
it("does not traverse shared immutable branches", () => {
  const shared = Object.defineProperty({}, "expensive", {
    enumerable: true,
    get: () => {
      throw new Error("Shared data was traversed");
    },
  });
  expect(jsonEqual({ shared, name: "PCB" }, { name: "PCB", shared })).toBe(
    true,
  );
});
