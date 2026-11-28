import { expect, it, vi } from "vitest";
import { createPlacementStore } from "./store";
import { SEED_TYPES, type ProjectDoc } from "./projectDoc";

it("imports gigapixel dimensions without reading image bytes or decoding a webview bitmap", async () => {
  const doc: ProjectDoc = { schemaVersion: 1, name: "Large image", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  const asset = { hash: "a".repeat(64), name: "high.jpg", size: 485938630 };
  const readAsset = vi.fn(); const imageInfo = vi.fn(async () => ({ width: 27168, height: 37408 }));
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }) }, { importAsset: async () => asset, readAsset, imageInfo });
  store.configureAutosave({ enabled: false });
  try {
    await store.openProject("C:\\test.pcbre"); await store.addVisualImageFlow(["C:\\high.jpg"]);
    expect(imageInfo).toHaveBeenCalledWith(asset.hash); expect(readAsset).not.toHaveBeenCalled();
    expect(store.visual.activePcb()!.images[0]).toMatchObject({ width: 27168, height: 37408, assetHash: asset.hash });
    expect(store.panelError()).toBe("");
  } finally { store.dispose(); }
});

it("probes gigapixel asset availability without reading its bytes", async () => {
  const hash="a".repeat(64);
  const doc: ProjectDoc={schemaVersion:1,name:"Probe",createdAt:"t",updatedAt:"t",types:SEED_TYPES,boards:[{id:"b",name:"Large",assetHash:hash,width:27168,height:37408}],components:[],assets:{[hash]:{hash,size:485938630,name:"high.jpg"}}};
  const readAsset=vi.fn();const checkAsset=vi.fn(async()=>true);
  const store=createPlacementStore({openProject:async()=>({doc,assets:doc.assets,path:"C:\\test.pcbre"})},{importAsset:vi.fn(),readAsset,checkAsset});
  try {await store.openProject("C:\\test.pcbre");expect(await store.probeAssets()).toEqual([]);expect(checkAsset).toHaveBeenCalledWith(hash);expect(readAsset).not.toHaveBeenCalled();}finally{store.dispose();}
});
