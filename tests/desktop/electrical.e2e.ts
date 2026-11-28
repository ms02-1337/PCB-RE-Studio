/// <reference types="mocha" />
import { browser } from "@wdio/globals";
import assert from "node:assert/strict";

declare global {
  interface Window {
    __electricalProbe: {
      open(path: string): Promise<void>;
      state(): {
        pcbs?: { id: string }[];
        diagnostics: Record<string, { revision: number }>;
        version: number;
        queue: number;
      };
      reset(): void;
      place(): Promise<void>;
      connect(): Promise<void>;
      assign(): Promise<void>;
      times(): { preview: number[]; commit: number[]; longTasks: number[] };
      rapid(): { elapsed: number; pending: number };
    };
  }
}

const fixture = process.env.PCB_ELECTRICAL_FIXTURE;
// Run only against an explicitly supplied disposable copy, never a user's original.
(fixture ? describe : describe.skip)("Background electrical editing", () => {
  it("keeps repeated component placement, traces and net assignment responsive", async () => {
    await browser.setTimeout({ script: 180000 });
    await browser.waitUntil(
      () => browser.execute(() => Boolean(window.__electricalProbe)),
      { timeout: 30000 },
    );
    const open = await browser.executeAsync(
      (path: string, done: (value: unknown) => void) => {
        window.__electricalProbe
          .open(path)
          .then(() => done(null))
          .catch((e: Error) => done(e.message));
      },
      fixture!,
    );
    assert.equal(open, null);
    await browser.execute(() =>
      document.querySelector<HTMLButtonElement>("#tab-2")?.click(),
    );
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const state = window.__electricalProbe.state();
          return state.pcbs?.every(
            (p) => state.diagnostics[p.id]?.revision === state.version,
          );
        }),
      { timeout: 120000 },
    );
    await browser.waitUntil(
      () =>
        browser.execute(
          () => !document.querySelector("#panel-2 .ve-loading-banner"),
        ),
      { timeout: 480000, interval: 2000, timeoutMsg: "The SEVCON photographs did not finish loading." },
    );
    await browser.pause(3000);
    await browser.execute(() => {
      const canvas = document.querySelector('canvas[aria-label="Visual editor photographs"]')!;
      const box = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new WheelEvent("wheel",{deltaY:500,clientX:box.x+box.width/2,clientY:box.y+box.height/2,cancelable:true}));
    });
    await browser.pause(1000);
    await browser.execute(() => window.__electricalProbe.reset());
    for (const operation of ["place", "connect", "assign"] as const) {
      const error = await browser.executeAsync(
        (
          operation: "place" | "connect" | "assign",
          done: (value: unknown) => void,
        ) => {
          window.__electricalProbe[operation]()
            .then(() => done(null))
            .catch((e: Error) => done(e.message));
        },
        operation,
      );
      assert.equal(error, null);
    }
    const metrics = await browser.execute(() =>
      window.__electricalProbe.times(),
    );
    console.log("ELECTRICAL_TIMINGS", JSON.stringify(metrics));
    const percentile = (values: number[], p: number) =>
      [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
    assert.ok(
      percentile(metrics.preview, 0.95) < 50,
      `p95 preview ${percentile(metrics.preview, 0.95)}ms`,
    );
    assert.ok(
      percentile(metrics.commit, 0.95) < 250,
      `p95 commit ${percentile(metrics.commit, 0.95)}ms`,
    );
    assert.ok(
      Math.max(0, ...metrics.longTasks) < 100,
      `longest task ${Math.max(0, ...metrics.longTasks)}ms`,
    );
    const rapid = await browser.execute(() => {
      const result=window.__electricalProbe.rapid();
      const canvas=document.querySelector('canvas[aria-label="Visual editor photographs"]')!;
      const box=canvas.getBoundingClientRect();
      canvas.dispatchEvent(new WheelEvent("wheel",{deltaY:-100,clientX:box.x+box.width/2,clientY:box.y+box.height/2,cancelable:true}));
      return result;
    });
    assert.equal(rapid.pending, 10);
    assert.ok(rapid.elapsed < 500);
    await browser.waitUntil(
      () => browser.execute(() => window.__electricalProbe.state().queue === 0),
      { timeout: 30000 },
    );
  });
});
