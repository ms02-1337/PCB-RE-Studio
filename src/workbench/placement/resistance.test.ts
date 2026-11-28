import { describe, expect, it } from "vitest";
import { withOhms } from "./resistance";

describe("resistor value units", () => {
  it("appends the ohm sign to resistor magnitudes", () => {
    expect(withOhms("Resistor", "4.7k")).toBe("4.7kΩ");
    expect(withOhms("Resistor", "10")).toBe("10Ω");
    expect(withOhms("Resistor", "1M")).toBe("1MΩ");
    expect(withOhms("Resistor", "10m")).toBe("10mΩ");
    expect(withOhms("Resistor", "4,7")).toBe("4,7Ω");
    expect(withOhms("Resistor", " 22k ")).toBe("22kΩ");
    expect(withOhms("SMD resistors", "10k")).toBe("10kΩ");
  });
  it("leaves values that already carry the unit or use other notations untouched", () => {
    expect(withOhms("Resistor", "10kΩ")).toBe("10kΩ");
    expect(withOhms("Resistor", "10 Ohm")).toBe("10 Ohm");
    expect(withOhms("Resistor", "4R7")).toBe("4R7");
    expect(withOhms("Resistor", "4k7")).toBe("4k7");
    expect(withOhms("Resistor", "DNP")).toBe("DNP");
  });
  it("only touches resistors and tolerates missing values", () => {
    expect(withOhms("Capacitor", "100")).toBe("100");
    expect(withOhms("IC", "10k")).toBe("10k");
    expect(withOhms(undefined, "10k")).toBe("10k");
    expect(withOhms("Resistor", undefined)).toBeUndefined();
    expect(withOhms("Resistor", "")).toBeUndefined();
  });
});
