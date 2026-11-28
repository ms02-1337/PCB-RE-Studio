import type { ComponentDefinition } from "../../../bridge/kicad";

interface Packet {
  definitions: [string, ComponentDefinition][];
  value: unknown;
}
/** Definitions cross the worker boundary once; raw KiCad text stays on the UI side. */
export function createCodec(origin = "ui") {
  const ids = new WeakMap<object, string>();
  const definitions = new Map<string, ComponentDefinition>();
  let sequence = 0;
  const walk = (
    value: unknown,
    transform: (v: Record<string, unknown>) => unknown,
  ): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v, transform));
    if (!value || typeof value !== "object") return value;
    const obj = value as Record<string, unknown>,
      replacement = transform(obj);
    if (replacement !== obj) return replacement;
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, walk(v, transform)]),
    );
  };
  return {
    encode(value: unknown): Packet {
      const added: Packet["definitions"] = [];
      const encoded = walk(value, (obj) => {
        if (!(
          "footprint" in obj &&
          "pinMap" in obj &&
          "referencePrefix" in obj
        ))
          return obj;
        const definition = obj as unknown as ComponentDefinition;
        let id = ids.get(definition);
        if (!id) {
          id = `${origin}-definition-${++sequence}`;
          ids.set(definition, id);
          definitions.set(id, definition);
          added.push([
            id,
            {
              ...definition,
              footprint: { ...definition.footprint, raw: "" },
              symbol: definition.symbol
                ? { ...definition.symbol, raw: "" }
                : undefined,
            },
          ]);
        }
        return { workerDefinition: id };
      });
      return { definitions: added, value: encoded };
    },
    decode<T>(packet: Packet): T {
      for (const [id, definition] of packet.definitions) {
        definitions.set(id, definition);
        ids.set(definition, id);
      }
      return walk(packet.value, (obj) => {
        if (typeof obj.workerDefinition !== "string") return obj;
        const definition = definitions.get(obj.workerDefinition);
        if (!definition) throw new Error("Unknown worker definition");
        return definition;
      }) as T;
    },
  };
}
