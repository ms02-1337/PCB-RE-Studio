import { describe, expect, it } from "vitest";
import { compareLibraryRows, parsePinCount } from "./libraryFilters";

describe("pin-count input", () => {
  it("distinguishes any count, zero, and invalid values", () => {
    expect(parsePinCount("")).toBeUndefined();
    expect(parsePinCount("0")).toBe(0);
    expect(parsePinCount("24")).toBe(24);
    for (const value of ["-1", "2.5", "NaN", "Infinity", "9007199254740992"]) expect(parsePinCount(value)).toBeNull();
  });
});
it("sorts saved components numerically with stable ties", () => {
  const rows = [{id:"b",name:"B",pinCount:2},{id:"a",name:"A",pinCount:2},{id:"z",name:"Z",pinCount:10}];
  expect([...rows].sort((a,b) => compareLibraryRows(a,b,{sortBy:"pins",sortDirection:"asc"})).map(row=>row.id)).toEqual(["a","b","z"]);
  expect([...rows].sort((a,b) => compareLibraryRows(a,b,{sortBy:"pins",sortDirection:"desc"})).map(row=>row.id)).toEqual(["z","a","b"]);
});
it("sorts saved components by added date, treating unknown dates as oldest", () => {
  const rows = [{id:"legacy",name:"Legacy",pinCount:1},{id:"newest",name:"Newest",pinCount:1,createdAt:300},{id:"oldest",name:"Oldest",pinCount:1,createdAt:100}];
  expect([...rows].sort((a,b) => compareLibraryRows(a,b,{sortBy:"added",sortDirection:"asc"})).map(row=>row.id)).toEqual(["legacy","oldest","newest"]);
  expect([...rows].sort((a,b) => compareLibraryRows(a,b,{sortBy:"added",sortDirection:"desc"})).map(row=>row.id)).toEqual(["newest","oldest","legacy"]);
  const tied = [{id:"b",name:"B",pinCount:1,createdAt:50},{id:"a",name:"A",pinCount:1,createdAt:50}];
  expect([...tied].sort((a,b) => compareLibraryRows(a,b,{sortBy:"added",sortDirection:"asc"})).map(row=>row.id)).toEqual(["a","b"]);
});
