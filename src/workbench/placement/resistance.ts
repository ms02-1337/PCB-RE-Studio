/** Resistor values read as ohms: the hover tooltip, the status-bar summary,
 * and the exported HTML report append the Ω sign to a resistor's bare
 * magnitude ("10", "4.7k", "1M", "4,7k"). Only components whose type name
 * says Resistor qualify, and anything else passes through untouched - values
 * that already carry the unit ("10kΩ", "10 Ohm"), R-notation magnitudes
 * ("4R7"), and non-magnitudes ("DNP"). Display-only: the stored value never
 * changes. */
export function withOhms(
  typeName: string | undefined,
  value: string | undefined,
): string | undefined {
  if (!value) return undefined;
  if (!/resistor/i.test(typeName ?? "")) return value;
  if (/Ω|ohm/i.test(value)) return value;
  const trimmed = value.trim();
  return /^\d+(?:[.,]\d+)?\s*[kKmM]?$/.test(trimmed) ? `${trimmed}Ω` : value;
}
