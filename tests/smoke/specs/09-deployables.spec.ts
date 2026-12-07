import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * Deployables on the map: deploying places tokens where the user clicks, spending a LIMITED
 * system's charge; redeploying moves them, recalling removes them, and 0 HP marks them destroyed.
 */

// With Lancer Weapon FX enabled, Sequencer reports each missing JB2A file
const MISSING_FX_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

/** Start a deployable chip's action without waiting for it; it resolves once placement is done. */
async function startAction(gm: Page, depId: string, field: string) {
  await gm.evaluate(
    ({ depId, field }) => {
      const g = globalThis as any;
      g.__smokeDeploy = g.game.actors.get(depId).beginDeployableActionFlow(field);
    },
    { depId, field }
  );
}

async function actionResult(gm: Page): Promise<boolean> {
  return gm.evaluate(() => (globalThis as any).__smokeDeploy);
}

/** Wait for the placement ghost, then click each scene point (moving there first). */
async function placeAt(gm: Page, points: { x: number; y: number }[], shiftKey = false) {
  await gm.waitForFunction(() => (globalThis as any).canvas.tokens.preview.children.length > 0);
  await gm.evaluate(
    ({ points, shiftKey }) => {
      const g = globalThis as any;
      const view = g.canvas.app.view as HTMLCanvasElement;
      for (const p of points) {
        const { x, y } = g.canvas.clientCoordinatesFromCanvas(p);
        const init = {
          clientX: x,
          clientY: y,
          shiftKey,
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          isPrimary: true,
        };
        view.dispatchEvent(new PointerEvent("pointermove", init));
        view.dispatchEvent(new PointerEvent("pointerdown", { ...init, button: 0, buttons: 1 }));
      }
    },
    { points, shiftKey }
  );
}

async function deployed(gm: Page, depId: string) {
  return gm.evaluate(depId => {
    const g = globalThis as any;
    return g.canvas.scene.tokens
      .filter((t: any) => t.actorId === depId)
      .map((t: any) => ({
        x: t.x,
        y: t.y,
        linked: t.actorLink,
        disposition: t.disposition,
        deployer: t.getFlag("lancer", "deployer") ?? null,
        id: t.id,
      }));
  }, depId);
}

async function charges(gm: Page, mechId: string): Promise<number> {
  return gm.evaluate(
    id => (globalThis as any).game.actors.get(id).items.find((i: any) => i.name === "Drone Rack").system.uses.value,
    mechId
  );
}

test.describe
  .serial("deployables", () => {
    test.beforeEach(({ log }) => log.allow(MISSING_FX_ASSETS));
    let mech = "";
    let mechUuid = "";
    let dep = "";

    test("a deployable takes its pilot's grit", async ({ gm, log }) => {
      const result = await gm.evaluate(async () => {
        const g = globalThis as any;
        const Actor = g.getDocumentClass("Actor");
        const pilot = await Actor.create({ name: "Dep Pilot", type: "pilot", system: { level: 4 } });
        const mech = await Actor.create({ name: "Dep Mech", type: "mech", system: { pilot: pilot.uuid } });
        await mech.createEmbeddedDocuments("Item", [
          {
            name: "Drone Rack",
            type: "mech_system",
            system: {
              lid: "ms_smoke_drone_rack",
              deployables: ["dep_smoke_drone"],
              tags: [{ lid: "tg_limited", val: "2" }],
              uses: { value: 2, max: 2 },
            },
          },
        ]);
        const dep = await Actor.create({
          name: "Smoke Drone",
          type: "deployable",
          system: {
            lid: "dep_smoke_drone",
            owner: mech.uuid,
            activation: "Quick",
            redeploy: "Quick",
            recall: "Quick",
            stats: { hp: "5 + @grit", size: 0.5 },
            detail: "Deploy it within Range 20.",
          },
        });
        const scene = await g.getDocumentClass("Scene").create({
          name: "Deployables",
          width: 1500,
          height: 1000,
          grid: { size: 100, type: 1 },
        });
        await scene.view();
        await new Promise(r => setTimeout(r, 1_000));
        const token = await mech.getTokenDocument({ x: 300, y: 300, disposition: 1 });
        await scene.createEmbeddedDocuments("Token", [token.toObject()]);
        const rack = mech.items.find((i: any) => i.name === "Drone Rack");
        return {
          mech: mech.id,
          mechUuid: mech.uuid,
          dep: dep.id,
          hp: dep.system.hp.max,
          limited: rack.isLimited(),
        };
      });
      mech = result.mech;
      mechUuid = result.mechUuid;
      dep = result.dep;
      expect(result.limited).toBe(true);
      expect(result.hp).toBe(7);
    });

    test("deploying places a token where clicked and spends a charge", async ({ gm, log }) => {
      await startAction(gm, dep, "activation");
      await placeAt(gm, [{ x: 750, y: 550 }]);
      expect(await actionResult(gm)).toBe(true);
      const tokens = await deployed(gm, dep);
      expect(tokens).toHaveLength(1);
      expect(tokens[0]).toMatchObject({ x: 700, y: 500, linked: false, disposition: 1, deployer: mechUuid });
      expect(await charges(gm, mech)).toBe(1);
    });

    test("cancelling placement deploys nothing and costs nothing", async ({ gm, log }) => {
      await startAction(gm, dep, "activation");
      await gm.waitForFunction(() => (globalThis as any).canvas.tokens.preview.children.length > 0);
      await gm.keyboard.press("Escape");
      expect(await actionResult(gm)).toBe(false);
      expect(await deployed(gm, dep)).toHaveLength(1);
      expect(await charges(gm, mech)).toBe(1);
    });

    test("redeploying moves it", async ({ gm, log }) => {
      const [before] = await deployed(gm, dep);
      await startAction(gm, dep, "redeploy");
      await placeAt(gm, [{ x: 1050, y: 250 }]);
      expect(await actionResult(gm)).toBe(true);
      const tokens = await deployed(gm, dep);
      expect(tokens).toHaveLength(1);
      expect(tokens[0]).toMatchObject({ x: 1000, y: 200 });
      expect(tokens[0].id).not.toBe(before.id);
      expect(await charges(gm, mech)).toBe(1);
    });

    test("a deployable at 0 HP is marked destroyed", async ({ gm, log }) => {
      const state = (hp: number) =>
        gm.evaluate(
          async ({ depId, hp }) => {
            const g = globalThis as any;
            const token = g.canvas.scene.tokens.find((t: any) => t.actorId === depId);
            await token.actor.update({ "system.hp.value": hp });
            await new Promise(r => setTimeout(r, 500));
            return token.actor.statuses.has(g.CONFIG.specialStatusEffects.DEFEATED);
          },
          { depId: dep, hp }
        );
      expect(await state(0)).toBe(true);
      expect(await state(3)).toBe(false);
    });

    test("recalling removes it", async ({ gm, log }) => {
      await startAction(gm, dep, "recall");
      expect(await actionResult(gm)).toBe(true);
      expect(await deployed(gm, dep)).toHaveLength(0);
    });

    test("several instances are placed one click each, and charges run out", async ({ gm, log }) => {
      await gm.evaluate(id => (globalThis as any).game.actors.get(id).update({ "system.instances": 2 }), dep);
      await startAction(gm, dep, "activation");
      await placeAt(gm, [
        { x: 550, y: 750 },
        { x: 750, y: 750 },
      ]);
      expect(await actionResult(gm)).toBe(true);
      expect((await deployed(gm, dep)).map(t => [t.x, t.y])).toEqual([
        [500, 700],
        [700, 700],
      ]);
      expect(await charges(gm, mech)).toBe(0);
      // No charges left: nothing to place
      await startAction(gm, dep, "activation");
      expect(await actionResult(gm)).toBe(false);
      expect(await deployed(gm, dep)).toHaveLength(2);
    });

    test("placement is limited to the deploy range, unless shift-clicked", async ({ gm, log }) => {
      await gm.evaluate(
        async ({ depId, mechId }) => {
          const g = globalThis as any;
          const dep = g.game.actors.get(depId);
          await dep.update({ "system.instances": 1, "system.detail": "Deploy it within Range 2." });
          const rack = g.game.actors.get(mechId).items.find((i: any) => i.name === "Drone Rack");
          await rack.update({ "system.uses.value": 2 });
        },
        { depId: dep, mechId: mech }
      );
      const before = (await deployed(gm, dep)).length;
      await startAction(gm, dep, "activation");
      await placeAt(gm, []);
      // The shaded area: the spaces within 2 of the mech (at 3,3), not counting its own
      const shaded = await gm.evaluate(() => {
        const g = globalThis as any;
        const area = g.canvas.tokens.preview.children
          .flatMap((c: any) => c.children ?? [])
          .find((c: any) => c.name === "deploy-range");
        return !!area;
      });
      expect(shaded).toBe(true);
      // 6 spaces away: refused, and placement goes on
      await placeAt(gm, [{ x: 950, y: 350 }]);
      expect(await deployed(gm, dep)).toHaveLength(before);
      // 2 spaces away: placed
      await placeAt(gm, [{ x: 550, y: 350 }]);
      expect(await actionResult(gm)).toBe(true);
      const tokens = await deployed(gm, dep);
      expect(tokens).toHaveLength(before + 1);
      expect(tokens.at(-1)).toMatchObject({ x: 500, y: 300 });
      // Shift-click places outside the range
      await startAction(gm, dep, "activation");
      await placeAt(gm, [{ x: 1250, y: 850 }], true);
      expect(await actionResult(gm)).toBe(true);
      expect((await deployed(gm, dep)).at(-1)).toMatchObject({ x: 1200, y: 800 });
    });
  });
