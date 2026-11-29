import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";
import { fixtureComponent } from "../src/workbench/electrical/testFixtures.ts";
import {
  cloneDocument,
  shareDocument,
} from "../src/workbench/documentMemory.ts";
import { projectSnapshot } from "../src/bridge/projectSnapshot.ts";
import type { ProjectDoc } from "../src/workbench/placement/projectDoc.ts";
const definition = fixtureComponent().definition;
definition.footprint.raw = " ".repeat(32768);
for (const count of [250, 1000]) {
  const components = Array.from({ length: count }, (_, i) => ({
    ...fixtureComponent(`r${i}`, `R${i}`),
    definition,
  }));
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Benchmark",
    types: [],
    boards: [],
    components: [],
    assets: {},
    createdAt: "t",
    updatedAt: "t",
    visualEditor: {
      activePcbId: "p",
      pcbs: [
        { id: "p", name: "PCB", layers: ["front"], images: [], components },
      ],
    },
  };
  const baseline: number[] = [],
    repaired: number[] = [];
  for (let i = 0; i < 7; i++) {
    let start = performance.now();
    const copy = JSON.parse(JSON.stringify(doc)) as ProjectDoc;
    copy.name = "Edited";
    baseline.push(performance.now() - start);
    start = performance.now();
    const draft = cloneDocument(doc);
    draft.name = "Edited";
    shareDocument(doc, draft);
    repaired.push(performance.now() - start);
  }
  baseline.sort((a, b) => a - b);
  repaired.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      count,
      baselineCloneMedianMs: baseline[3],
      repairedCloneAndShareMedianMs: repaired[3],
      hydratedMiB: Buffer.byteLength(JSON.stringify(doc)) / 1048576,
      savePacketMiB:
        Buffer.byteLength(JSON.stringify(projectSnapshot(doc))) / 1048576,
    }),
  );
}
