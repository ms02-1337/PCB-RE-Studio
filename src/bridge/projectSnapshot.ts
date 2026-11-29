import type { ComponentDefinition } from "./kicad";
import type { ProjectDoc } from "../workbench/placement/projectDoc";

/** Intern immutable definitions before Tauri serializes the document. */
export function projectSnapshot(doc: ProjectDoc): unknown {
  if (!doc.visualEditor?.pcbs.some((p) => p.components?.length)) return doc;
  const ids = new Map<ComponentDefinition, string>();
  const definitionSnapshots: Record<string, ComponentDefinition> = {};
  const pcbs = doc.visualEditor.pcbs.map((p) => ({
    ...p,
    components: p.components?.map((c) => {
      let key = ids.get(c.definition);
      if (!key) {
        key = `d${ids.size}`;
        ids.set(c.definition, key);
        definitionSnapshots[key] = c.definition;
      }
      const { definition, ...instance } = c;
      void definition;
      return { ...instance, definitionKey: key };
    }),
  }));
  return {
    ...doc,
    visualEditor: { ...doc.visualEditor, pcbs },
    definitionSnapshots,
  };
}
