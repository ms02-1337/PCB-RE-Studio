import type { PlacementStore } from "../../placement/store";
import type { createComponentEditor } from "../ComponentEditor";
import type { createCopperEditor } from "../../visual/CopperEditor";
import { padPoint } from "../domain";
import { visualId } from "../../visual/model";

/** Included only in explicitly instrumented desktop-test builds. */
export function installDesktopProbe(
  store: PlacementStore,
  components: ReturnType<typeof createComponentEditor>,
  copper: ReturnType<typeof createCopperEditor>,
) {
  const root = window as unknown as Record<string, unknown>;
  const times: {
    preview: number[];
    commit: number[];
    longTasks: number[];
    input: number[];
  } = {
    preview: [],
    commit: [],
    longTasks: [],
    input: [],
  };
  const observer = new PerformanceObserver((list) => {
    for (const item of list.getEntries()) times.longTasks.push(item.duration);
  });
  observer.observe({ type: "longtask", buffered: false });
  const measure = async (action: () => void) => {
    const start = performance.now();
    action();
    times.input.push(performance.now() - start);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    times.preview.push(performance.now() - start);
    await store.electrical.flush();
    times.commit.push(performance.now() - start);
  };
  let recentTargets: {padIds:string[]; copperIds:string[]} | undefined;
  root.__electricalProbe = {
    open: async (path: string) => {
      store.configureAutosave({ enabled: false });
      await store.openProject(path);
    },
    state: () => ({
      pcbs: store.doc()?.visualEditor?.pcbs.map((p) => ({
        id: p.id,
        components: p.components?.length,
        traces: p.traces?.length,
        vias: p.vias?.length,
      })),
      queue: store.electrical.queue().length,
      failure: store.electrical.failure(),
      confirm: store.electrical.confirmation(),
      diagnostics: store.electrical.diagnostics(),
      version: store.electrical.version(),
    }),
    reset: () => {
      times.preview = [];
      times.commit = [];
      times.longTasks = [];
      times.input = [];
      performance.clearMeasures();
    },
    times: () => ({
      ...times,
      phases: performance
        .getEntriesByType("measure")
        .filter((e) => e.name.startsWith("pcb."))
        .map((e) => [e.name, e.duration]),
    }),
    place: async (count = 24) => {
      const p = store.visual.activePcb()!;
      const d = p.components?.find(
        (c) =>
          c.definition.footprint.name.includes("R_1206") &&
          c.definition.symbol?.name.includes("R_Small"),
      )?.definition;
      if (!d) throw new Error("R_1206 / R_Small fixture missing");
      components.arm(d);
      // The pointer click is a separate event after the placement tool opens.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const maxX = Math.max(...(p.components ?? []).map((c) => c.x));
      for (let i = 0; i < count; i++)
        await measure(() => components.down({
          x: maxX + (20 + (i % 6) * 8) * (p.pxPerMm ?? 1),
          y: Math.floor(i / 6) * 8 * (p.pxPerMm ?? 1),
        }));
      components.cancel();
    },
    rapid: () => {
      const p = store.visual.activePcb()!,
        d = p.components!.find((c) =>
          c.definition.footprint.name.includes("R_1206"),
        )!.definition;
      components.arm(d);
      const start = performance.now();
      for (let i = 0; i < 10; i++)
        components.down({
          x: (100 + i * 8) * (p.pxPerMm ?? 1),
          y: -100 * (p.pxPerMm ?? 1),
        });
      components.cancel();
      return {
        elapsed: performance.now() - start,
        pending: store.electrical.queue().length,
      };
    },
    connect: async () => {
      const p=store.visual.activePcb()!;
      const [a,b]=p.components!.slice(-2);
      const pa=a.definition.footprint.pads.find(pad=>pad.number)!;
      const pb=b.definition.footprint.pads.find(pad=>pad.number)!;
      const px=p.pxPerMm??1;
      const start=padPoint(a,pa,px), end=padPoint(b,pb,px);
      const via={id:visualId(),x:end.x,y:end.y+6*px,diameter:px,drill:px/2};
      const zone={id:visualId(),layerId:b.layerId,points:[{x:end.x,y:end.y-4*px},{x:end.x+2*px,y:end.y-4*px},{x:end.x,y:end.y-2*px}]};
      const ids=[visualId(),visualId()];
      const first={id:ids[0],layerId:b.layerId,width:.3*px,points:[start,end],startPad:{componentId:a.id,terminal:pa.number},endPad:{componentId:b.id,terminal:pb.number}};
      const second={id:ids[1],layerId:b.layerId,width:.3*px,points:[end,{x:via.x,y:via.y}],startPad:{componentId:b.id,terminal:pb.number}};
      await measure(()=>copper.commitMoved({...p,traces:[...(p.traces??[]),first]},[first.id]));
      const next=store.visual.activePcb()!;
      await measure(()=>copper.commitMoved({...next,traces:[...(next.traces??[]),second],vias:[...(next.vias??[]),via],zones:[...(next.zones??[]),zone]},[second.id,via.id]));
      recentTargets={padIds:[`${b.id}:${pb.number}`],copperIds:[...ids,via.id,zone.id]};
    },
    assign: async () => {
      if(!recentTargets)throw new Error("Create the test traces before assigning nets.");
      const targets=recentTargets;
      const netId=store.visual.activePcb()!.nets![0].id;
      await measure(()=>copper.assignNet({padIds:targets.padIds},netId));
      for(const id of targets.copperIds)await measure(()=>copper.assignNet({copperIds:[id]},netId));
      await measure(()=>copper.assignNet(targets,netId));
    },
    approve: () =>
      store.electrical.answer({
        choice: store.electrical.confirmation()?.prompt.choices?.[0]?.id,
      }),
    cancel: () => store.electrical.cancel(store.electrical.queue()[0]?.id),
  };
  return () => {
    observer.disconnect();
    delete root.__electricalProbe;
  };
}
