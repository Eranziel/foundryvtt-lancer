import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * Mines: planted next to the deployer and not next to another mine, armed once the deployer steps away out of combat (at
 * the end of the deployer's turn in it), set off by characters moving next to them, and resolved
 * from a card with each target's save and the damage roll.
 */

// With Lancer Weapon FX enabled, Sequencer reports each missing JB2A file
const MISSING_FX_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

async function startAction(gm: Page, depId: string) {
  await gm.evaluate(depId => {
    const g = globalThis as any;
    g.__smokeDeploy = g.game.actors.get(depId).beginDeployableActionFlow("activation");
  }, depId);
}

/** Wait for the placement ghost, then click each scene point (moving there first). */
async function placeAt(gm: Page, points: { x: number; y: number }[]) {
  await gm.waitForFunction(() => (globalThis as any).canvas.tokens.preview.children.length > 0);
  await gm.evaluate(points => {
    const g = globalThis as any;
    const view = g.canvas.app.view as HTMLCanvasElement;
    for (const p of points) {
      const { x, y } = g.canvas.clientCoordinatesFromCanvas(p);
      const init = { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, isPrimary: true };
      view.dispatchEvent(new PointerEvent("pointermove", init));
      view.dispatchEvent(new PointerEvent("pointerdown", { ...init, button: 0, buttons: 1 }));
    }
  }, points);
}

/** The tokens of a deployable on the scene, with their mine state and trigger areas. */
async function mines(gm: Page, depId: string) {
  return gm.evaluate(depId => {
    const g = globalThis as any;
    const scene = g.canvas.scene;
    return scene.tokens
      .filter((t: any) => t.actorId === depId)
      .map((t: any) => ({
        id: t.id,
        x: t.x,
        y: t.y,
        armed: t.getFlag("lancer", "mine")?.armed ?? null,
        regions: scene.regions
          .filter((r: any) => r.getFlag("lancer", "mineToken") === t.id)
          .map((r: any) => r.behaviors.contents.map((b: any) => b.type).join(",")),
      }));
  }, depId);
}

/**
 * Arm every planted mine. The mech that plants them stays put in these tests, so out of combat they'd
 * wait for it to step away; the last test checks that.
 */
async function armAll(gm: Page) {
  await gm.evaluate(async () => {
    const g = globalThis as any;
    const scene = g.canvas.scene;
    const updates = scene.tokens
      .filter((t: any) => t.getFlag("lancer", "mine"))
      .map((t: any) => ({ _id: t.id, "flags.lancer.mine": { armed: true, armOnLeave: false } }));
    await scene.updateEmbeddedDocuments("Token", updates);
  });
}

async function mineRegionCount(gm: Page) {
  return gm.evaluate(
    () => (globalThis as any).canvas.scene.regions.filter((r: any) => r.getFlag("lancer", "mineToken")).length
  );
}

/** Move a token by its actor's id, and give region events and any detonation time to finish. */
async function moveToken(gm: Page, actorId: string, to: { x: number; y: number }) {
  await gm.evaluate(
    async ({ actorId, to }) => {
      const g = globalThis as any;
      const token = g.canvas.scene.tokens.find((t: any) => t.actorId === actorId);
      await token.update(to);
      await token.object?.movementAnimationPromise;
      await new Promise(r => setTimeout(r, 1_500));
    },
    { actorId, to }
  );
}

async function tokenAt(gm: Page, actorId: string) {
  return gm.evaluate(actorId => {
    const t = (globalThis as any).canvas.scene.tokens.find((t: any) => t.actorId === actorId);
    return { x: t.x, y: t.y };
  }, actorId);
}

/** The latest detonation card: its targets and buttons. */
async function lastDetonation(gm: Page) {
  return gm.evaluate(() => {
    const g = globalThis as any;
    const message = g.game.messages.contents.findLast((m: any) => m.getFlag("lancer", "mineDetonation"));
    if (!message) return null;
    const data = message.getFlag("lancer", "mineDetonation");
    return {
      id: message.id,
      detonation: data.id,
      name: data.name,
      targets: data.targets.map((t: any) => t.name),
      saves: (message.content.match(/data-flow-type="mineSave"/g) ?? []).length,
      damage: message.content.includes('data-flow-type="mineDamage"'),
    };
  });
}

/** Pin the next d20s to a face. */
async function pinD20(gm: Page, d20: number) {
  await gm.evaluate(async d20 => {
    const g = globalThis as any;
    g.__smokeRandom ??= g.CONFIG.Dice.randomUniform;
    const r = (d20 - 0.5) / 20;
    g.CONFIG.Dice.randomUniform = () => r;
    if ((await new g.Roll("1d20").evaluate()).total !== d20) g.CONFIG.Dice.randomUniform = () => 1 - r;
  }, d20);
}

async function unpinD20(gm: Page) {
  await gm.evaluate(() => {
    const g = globalThis as any;
    if (g.__smokeRandom) g.CONFIG.Dice.randomUniform = g.__smokeRandom;
  });
}

/** Click a button on a chat card, in place (the chat log may be scrolled). */
async function clickCardButton(gm: Page, messageId: string, selector: string) {
  await gm.waitForSelector(`[data-message-id="${messageId}"] ${selector}`, { state: "attached" });
  await gm.evaluate(
    ({ messageId, selector }) =>
      document.querySelector<HTMLElement>(`[data-message-id="${messageId}"] ${selector}`)!.click(),
    { messageId, selector }
  );
}

/** Confirm the HUD that names this actor (see 08-table-conditions). */
async function confirmHud(gm: Page, actorName: string) {
  const name = actorName.toUpperCase();
  const pick = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button[data-button="submit"]')].find(b => {
      if (!b.offsetParent) return false;
      let el: HTMLElement | null = b;
      for (let i = 0; i < 8 && el; i++, el = el.parentElement) {
        if (el.querySelectorAll('button[data-button="submit"]').length > 1) return false;
        if (el.textContent?.toUpperCase().includes(name)) return true;
      }
      return false;
    });
  await gm.waitForFunction(pick, name);
  await gm.evaluate(`(${pick})(${JSON.stringify(name)}).click()`);
}

/** Roll a target's save from the latest detonation card; returns the save card's text. */
async function rollSave(gm: Page, actorId: string, d20: number) {
  const card = (await lastDetonation(gm))!;
  const { uuid, name } = await gm.evaluate(actorId => {
    const t = (globalThis as any).canvas.scene.tokens.find((t: any) => t.actorId === actorId);
    return { uuid: t.actor.uuid, name: t.actor.name };
  }, actorId);
  const before = await gm.evaluate(() => (globalThis as any).game.messages.size);
  await pinD20(gm, d20);
  await clickCardButton(gm, card.id, `[data-flow-type="mineSave"][data-actor-id="${uuid}"]`);
  await confirmHud(gm, name);
  await gm.waitForFunction(n => (globalThis as any).game.messages.size > n, before, { timeout: 15_000 });
  await unpinD20(gm);
  return gm.evaluate(() => {
    const m = (globalThis as any).game.messages.contents.at(-1);
    return { text: m.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), save: m.getFlag("lancer", "mineSave") };
  });
}

test.describe
  .serial("mines", () => {
    test.beforeEach(({ log }) => log.allow(MISSING_FX_ASSETS));
    const ids: Record<string, string> = {};

    test("set up a mech with mines, a foe and an ally", async ({ gm, log }) => {
      Object.assign(
        ids,
        await gm.evaluate(async () => {
          const g = globalThis as any;
          const Actor = g.getDocumentClass("Actor");
          const pilot = await Actor.create({ name: "Mine Pilot", type: "pilot", system: { level: 2 } });
          const mech = await Actor.create({ name: "Mine Mech", type: "mech", system: { pilot: pilot.uuid } });
          const kinds = ["Explosive Mine", "Mesmer Mine", "Smoke Mine", "Grounding Mine"];
          const lid = (name: string) => "dep_" + name.toLowerCase().replace(/\s+/g, "_");
          await mech.createEmbeddedDocuments("Item", [
            {
              name: "Mine Rack",
              type: "mech_system",
              system: {
                lid: "ms_smoke_mine_rack",
                deployables: kinds.map(lid),
                tags: [{ lid: "tg_limited", val: "20" }],
                uses: { value: 20, max: 20 },
              },
            },
          ]);
          const out: Record<string, string> = { mech: mech.id };
          for (const name of kinds) {
            const dep = await Actor.create({
              name,
              type: "deployable",
              system: { lid: lid(name), owner: mech.uuid, type: "Mine", activation: "Quick", stats: { size: 0.5 } },
            });
            out[name.split(" ")[0].toLowerCase()] = dep.id;
          }
          const foe = await Actor.create({ name: "Mine Walker", type: "npc", prototypeToken: { disposition: -1 } });
          const ally = await Actor.create({ name: "Mine Friend", type: "npc", prototypeToken: { disposition: 1 } });
          out.foe = foe.id;
          out.ally = ally.id;
          const scene = await g.getDocumentClass("Scene").create({
            name: "Minefield",
            width: 1500,
            height: 1000,
            grid: { size: 100, type: 1 },
          });
          await scene.view();
          await new Promise(r => setTimeout(r, 1_000));
          const tokens = [
            (await mech.getTokenDocument({ x: 300, y: 300, disposition: 1 })).toObject(),
            (await foe.getTokenDocument({ x: 900, y: 400 })).toObject(),
            (await ally.getTokenDocument({ x: 900, y: 700, disposition: 1 })).toObject(),
          ];
          await scene.createEmbeddedDocuments("Token", tokens);
          return out;
        })
      );
      expect(ids.explosive).toBeTruthy();
    });

    test("a planted mine waits for its deployer to step away, with a trigger area and a card for its side", async ({
      gm,
      log,
    }) => {
      await startAction(gm, ids.explosive);
      await placeAt(gm, [{ x: 450, y: 350 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      const [mine] = await mines(gm, ids.explosive);
      expect(mine).toMatchObject({ x: 400, y: 300, armed: false, regions: ["mine"] });
      const card = await gm.evaluate(() => {
        const m = (globalThis as any).game.messages.contents.findLast((m: any) => m.content.includes("mineDetonate"));
        return { text: m.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), whisper: m.whisper.length };
      });
      expect(card.text.toUpperCase()).toContain("EXPLOSIVE MINE PLANTED");
      expect(card.text).toContain("Arms once Mine Mech moves away from it.");
      expect(card.whisper).toBeGreaterThan(0);
      await armAll(gm);
    });

    test("a mine can't go next to another mine", async ({ gm, log }) => {
      await startAction(gm, ids.mesmer);
      // Adjacent to the Explosive Mine: refused, placement goes on
      await placeAt(gm, [{ x: 450, y: 450 }]);
      expect(await mines(gm, ids.mesmer)).toHaveLength(0);
      // Two spaces from it, next to the mech: planted
      await placeAt(gm, [{ x: 250, y: 350 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      expect(await mines(gm, ids.mesmer)).toMatchObject([{ x: 200, y: 300, armed: false }]);
      await armAll(gm);
    });

    test("a character moving next to an armed mine stops there and sets it off", async ({ gm, log }) => {
      await moveToken(gm, ids.foe, { x: 100, y: 400 });
      // Stopped on entering the space next to the mine
      expect(await tokenAt(gm, ids.foe)).toEqual({ x: 500, y: 400 });
      expect(await mines(gm, ids.explosive)).toHaveLength(0);
      const card = (await lastDetonation(gm))!;
      // Burst 1 also catches the mech that planted it, next to it
      expect(card).toMatchObject({ name: "Explosive Mine", saves: 2, damage: true });
      expect([...card.targets].sort()).toEqual(["Mine Mech", "Mine Walker"]);
      // The Mesmer Mine, out of reach, is untouched
      expect(await mines(gm, ids.mesmer)).toHaveLength(1);
      expect(await mineRegionCount(gm)).toBe(1);
    });

    test("a passed save halves the mine's damage", async ({ gm, log }) => {
      const save = await rollSave(gm, ids.foe, 20);
      expect(save.text).toContain("Saved");
      expect(save.save).toMatchObject({ success: true });
      const card = (await lastDetonation(gm))!;
      const before = await gm.evaluate(() => (globalThis as any).game.messages.size);
      await clickCardButton(gm, card.id, '[data-flow-type="mineDamage"]');
      await confirmHud(gm, "Mine Walker");
      await gm.waitForFunction(n => (globalThis as any).game.messages.size > n, before, { timeout: 15_000 });
      // The walker passed and takes half; the mech hasn't rolled, so takes it all
      const targets = await gm.evaluate(() => {
        const g = globalThis as any;
        return g.game.messages.contents
          .at(-1)
          .getFlag("lancer", "damageData")
          .targetDamageResults.map((t: any) => [g.fromUuidSync(t.target).name, t.half_damage])
          .sort();
      });
      expect(targets).toEqual([
        ["Mine Mech", false],
        ["Mine Walker", true],
      ]);
    });

    test("failing a Mesmer Mine's save immobilizes", async ({ gm, log }) => {
      await moveToken(gm, ids.foe, { x: 100, y: 400 });
      expect(await tokenAt(gm, ids.foe)).toEqual({ x: 300, y: 400 });
      const card = (await lastDetonation(gm))!;
      // Burst 2 catches the foe and the mech that planted it
      expect(card.name).toBe("Mesmer Mine");
      expect([...card.targets].sort()).toEqual(["Mine Mech", "Mine Walker"]);
      expect(card.damage).toBe(false);
      const save = await rollSave(gm, ids.foe, 1);
      expect(save.text).toContain("Failed");
      const immobilized = await gm.evaluate(
        id => (globalThis as any).canvas.scene.tokens.find((t: any) => t.actorId === id).actor.statuses.has("immobilized"),
        ids.foe
      );
      expect(immobilized).toBe(true);
    });

    test("a Smoke Mine ignores foes, and an ally setting it off leaves soft cover", async ({ gm, log }) => {
      await startAction(gm, ids.smoke);
      await placeAt(gm, [{ x: 350, y: 250 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      await armAll(gm);
      expect(await mines(gm, ids.smoke)).toHaveLength(1);
      await moveToken(gm, ids.foe, { x: 400, y: 200 });
      expect(await mines(gm, ids.smoke)).toHaveLength(1);
      await moveToken(gm, ids.ally, { x: 200, y: 100 });
      expect(await mines(gm, ids.smoke)).toHaveLength(0);
      const smoke = await gm.evaluate(allyId => {
        const g = globalThis as any;
        const region = g.canvas.scene.regions.find((r: any) => r.getFlag("lancer", "smoke"));
        if (!region) return null;
        const ally = g.canvas.scene.tokens.find((t: any) => t.actorId === allyId);
        return {
          cover: region.behaviors.contents.map((b: any) => `${b.type}:${b.system.cover}`),
          byAlly: region.getFlag("lancer", "smoke").actorUuid === ally.actor.uuid,
        };
      }, ids.ally);
      expect(smoke).toEqual({ cover: ["cover:soft"], byAlly: true });
    });

    test("a remote mine has no trigger area and goes off on the targeted character", async ({ gm, log }) => {
      await startAction(gm, ids.grounding);
      await placeAt(gm, [{ x: 250, y: 450 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      expect(await mines(gm, ids.grounding)).toMatchObject([{ regions: [] }]);
      const planted = await gm.evaluate(depId => {
        const g = globalThis as any;
        const token = g.canvas.scene.tokens.find((t: any) => t.actorId === depId);
        return g.game.messages.contents.findLast((m: any) => m.content.includes(token.uuid)).id;
      }, ids.grounding);
      await gm.evaluate(foeId => {
        const g = globalThis as any;
        const foe = g.canvas.scene.tokens.find((t: any) => t.actorId === foeId);
        foe.object.setTarget(true, { releaseOthers: true });
      }, ids.foe);
      await clickCardButton(gm, planted, '[data-flow-type="mineDetonate"]');
      await gm.waitForFunction(() => (globalThis as any).game.messages.contents.at(-1).getFlag("lancer", "mineDetonation"));
      expect(await lastDetonation(gm)).toMatchObject({ name: "Grounding Mine", targets: ["Mine Walker"], saves: 1 });
      expect(await mines(gm, ids.grounding)).toHaveLength(0);
      await rollSave(gm, ids.foe, 1);
      const prone = await gm.evaluate(
        id => (globalThis as any).canvas.scene.tokens.find((t: any) => t.actorId === id).actor.statuses.has("prone"),
        ids.foe
      );
      expect(prone).toBe(true);
      await gm.evaluate(() => (globalThis as any).game.user.targets.forEach((t: any) => t.setTarget(false)));
    });

    test("disarming removes a mine and its trigger area", async ({ gm, log }) => {
      await startAction(gm, ids.explosive);
      await placeAt(gm, [{ x: 250, y: 350 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      const [mine] = await mines(gm, ids.explosive);
      expect(mine.regions).toEqual(["mine"]);
      const planted = await gm.evaluate(
        id => (globalThis as any).game.messages.contents.findLast((m: any) => m.content.includes(id)).id,
        mine.id
      );
      await clickCardButton(gm, planted, '[data-flow-type="mineDisarm"]');
      await gm.waitForFunction(id => !(globalThis as any).canvas.scene.tokens.get(id), mine.id);
      await gm.waitForFunction(() => {
        const g = globalThis as any;
        return !g.canvas.scene.regions.some((r: any) => r.getFlag("lancer", "mineToken"));
      });
    });

    test("in combat, a mine arms at the end of its deployer's turn", async ({ gm, log }) => {
      await gm.evaluate(async () => {
        const g = globalThis as any;
        const scene = g.canvas.scene;
        const combat = await g.getDocumentClass("Combat").create({ scene: scene.id, active: true });
        await combat.createEmbeddedDocuments(
          "Combatant",
          scene.tokens
            .filter((t: any) => !t.actor?.is_deployable?.())
            .map((t: any) => ({ tokenId: t.id, sceneId: scene.id, actorId: t.actorId }))
        );
        await combat.startCombat();
      });
      const step = (action: "activate" | "deactivate") =>
        gm.evaluate(
          async ({ action, mechId }) => {
            const g = globalThis as any;
            const combat = g.game.combat;
            const c = combat.combatants.find((c: any) => c.actorId === mechId);
            if (action === "activate") await combat.activateCombatant(c.id);
            else await combat.deactivateCombatant(c.id);
            await new Promise(r => setTimeout(r, 1_000));
          },
          { action, mechId: ids.mech }
        );
      await step("activate");
      await startAction(gm, ids.explosive);
      await placeAt(gm, [{ x: 250, y: 250 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      expect(await mines(gm, ids.explosive)).toMatchObject([{ armed: false }]);
      await step("deactivate");
      expect(await mines(gm, ids.explosive)).toMatchObject([{ armed: true }]);
      await gm.evaluate(async depId => {
        const g = globalThis as any;
        await g.game.combat.delete();
        // Clear it away, or the mech stepping off in the next test would set it off
        await g.canvas.scene.tokens.find((t: any) => t.actorId === depId).delete();
      }, ids.explosive);
    });

    test("out of combat, a mine arms once its deployer steps away, without going off", async ({ gm, log }) => {
      await startAction(gm, ids.explosive);
      await placeAt(gm, [{ x: 250, y: 450 }]);
      expect(await gm.evaluate(() => (globalThis as any).__smokeDeploy)).toBe(true);
      expect(await mines(gm, ids.explosive)).toMatchObject([{ armed: false }]);
      // Past the mine and out of reach: through spaces next to it, which doesn't set off an unarmed mine
      await moveToken(gm, ids.mech, { x: 300, y: 700 });
      expect(await tokenAt(gm, ids.mech)).toEqual({ x: 300, y: 700 });
      expect(await mines(gm, ids.explosive)).toMatchObject([{ armed: true }]);
    });
  });
