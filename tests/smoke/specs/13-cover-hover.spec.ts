import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * Pointing at a cover region outlines and labels it for everyone, players included: H2 for hard cover
 * of Size 2, S for soft cover. Regions without a cover behavior, or with it disabled, show nothing.
 */

const PLAYER = "Cover Hover Player";

/** Move the pointer to a scene point and return the labels drawn in the controls layer. */
async function hoverLabels(page: Page, point: { x: number; y: number }): Promise<string[]> {
  return page.evaluate(async point => {
    const g = globalThis as any;
    const view = g.canvas.app.view as HTMLCanvasElement;
    const { x, y } = g.canvas.clientCoordinatesFromCanvas(point);
    const init = { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, isPrimary: true };
    view.dispatchEvent(new PointerEvent("pointermove", init));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const labels: string[] = [];
    const walk = (o: any) => {
      if (typeof o?.text === "string" && o.parent?.eventMode === "none") labels.push(o.text);
      for (const c of o?.children ?? []) walk(c);
    };
    walk(g.canvas.controls);
    return labels.sort();
  }, point);
}

test("cover regions show their outline and label on hover, for players too", async ({ gm, browser }) => {
  test.setTimeout(300_000);
  const sceneId = await gm.evaluate(async player => {
    const g = globalThis as any;
    const rect = (x: number, y: number, w: number, h: number) => ({
      type: "rectangle",
      x,
      y,
      width: w,
      height: h,
      rotation: 0,
      hole: false,
    });
    const scene = await g.Scene.create({ name: "Cover hover smoke", width: 1500, height: 1000, grid: { size: 100 } });
    await scene.createEmbeddedDocuments("Region", [
      {
        name: "Hard 2",
        color: "#ff0000",
        shapes: [rect(100, 100, 200, 200)],
        behaviors: [{ type: "cover", system: { cover: "hard", size: 2 } }],
      },
      {
        name: "Soft",
        color: "#00ff00",
        shapes: [rect(600, 100, 200, 200)],
        behaviors: [{ type: "cover", system: { cover: "soft" } }],
      },
      { name: "Plain", shapes: [rect(100, 600, 200, 200)], behaviors: [] },
      {
        name: "Disabled",
        shapes: [rect(600, 600, 200, 200)],
        behaviors: [{ type: "cover", disabled: true, system: { cover: "hard", size: 1 } }],
      },
    ]);
    await scene.activate();
    if (!g.game.users.getName(player)) await g.User.create({ name: player, role: 1 });
    return scene.id;
  }, PLAYER);

  await gm.waitForFunction(
    id => (globalThis as any).canvas.scene?.id === id && (globalThis as any).canvas.ready,
    sceneId
  );
  // The GM sees it too
  expect(await hoverLabels(gm, { x: 200, y: 200 })).toEqual(["H2"]);

  const context = await browser.newContext();
  const player = await context.newPage();
  try {
    await player.goto("/join");
    await player.selectOption('select[name="userId"]', { label: PLAYER });
    await Promise.all([player.waitForURL(/\/game/), player.click('button[name="join"]')]);
    await player.waitForFunction(
      id =>
        (globalThis as any).game?.ready &&
        (globalThis as any).canvas.scene?.id === id &&
        (globalThis as any).canvas.ready,
      sceneId,
      { timeout: 60_000 }
    );
    expect(await player.evaluate(() => (globalThis as any).game.user.isGM)).toBe(false);

    expect(await hoverLabels(player, { x: 200, y: 200 })).toEqual(["H2"]);
    expect(await hoverLabels(player, { x: 700, y: 200 })).toEqual(["S"]);
    expect(await hoverLabels(player, { x: 200, y: 700 })).toEqual([]);
    expect(await hoverLabels(player, { x: 700, y: 700 })).toEqual([]);
    expect(await hoverLabels(player, { x: 1200, y: 500 })).toEqual([]);

    // A behavior change shows while the pointer stays put
    await hoverLabels(player, { x: 200, y: 200 });
    await gm.evaluate(async id => {
      const g = globalThis as any;
      const region = g.game.scenes.get(id).regions.getName("Hard 2");
      await region.behaviors.contents[0].update({ "system.size": 1 });
    }, sceneId);
    await player.waitForFunction(() => {
      const labels: string[] = [];
      const walk = (o: any) => {
        if (typeof o?.text === "string" && o.parent?.eventMode === "none") labels.push(o.text);
        for (const c of o?.children ?? []) walk(c);
      };
      walk((globalThis as any).canvas.controls);
      return labels.join() === "H1";
    });

    // Players can turn it off
    await player.evaluate(() => (globalThis as any).game.settings.set("lancer", "coverHover", false));
    expect(await hoverLabels(player, { x: 700, y: 200 })).toEqual([]);
  } finally {
    await context.close();
    await gm.evaluate(async id => {
      const g = globalThis as any;
      await g.game.scenes.get(id)?.delete();
    }, sceneId);
  }
});
