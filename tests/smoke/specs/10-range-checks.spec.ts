import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * The attack HUD warns about targets beyond the attack's reach or out of line of sight. The warning
 * doesn't stop the roll.
 */

// With Lancer Weapon FX enabled, Sequencer reports each missing JB2A file
const MISSING_FX_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

/** Target the named tokens, open the attack HUD for one of the attacker's weapons, read its warnings. */
async function attackWarnings(gm: Page, attackerId: string, weapon: string, targets: string[]): Promise<string[]> {
  await gm.evaluate(
    ({ attackerId, weapon, targets }) => {
      const g = globalThis as any;
      for (const t of g.canvas.tokens.placeables) t.setTarget(targets.includes(t.name), { releaseOthers: false });
      const item = g.game.actors.get(attackerId).items.find((i: any) => i.name === weapon);
      g.__smokeAttack = item.beginWeaponAttackFlow();
    },
    { attackerId, weapon, targets }
  );
  await gm.waitForSelector("#accdiff-hud");
  // Give the HUD a moment to settle its derived state
  await gm.waitForTimeout(500);
  const warnings = await gm.evaluate(() =>
    [...document.querySelectorAll("#accdiff-hud .accdiff-range-warning")].map(e =>
      (e.textContent ?? "").replace(/\s+/g, " ").trim()
    )
  );
  await gm.evaluate(() => document.querySelector<HTMLButtonElement>("#accdiff-hud button.cancel")!.click());
  await gm.waitForSelector("#accdiff-hud", { state: "detached" });
  await gm.evaluate(() => (globalThis as any).__smokeAttack);
  return warnings;
}

test.describe
  .serial("attack range checks", () => {
    test.beforeEach(({ log }) => log.allow(MISSING_FX_ASSETS));
    let gunner = "";

    test("set up attacker and targets", async ({ gm, log }) => {
      gunner = await gm.evaluate(async () => {
        const g = globalThis as any;
        const Actor = g.getDocumentClass("Actor");
        const [gunner, near, far] = await Actor.create([
          { name: "Gunner", type: "npc", prototypeToken: { actorLink: true } },
          { name: "Near Target", type: "npc" },
          { name: "Far Target", type: "npc" },
        ]);
        await gunner.createEmbeddedDocuments("Item", [
          {
            name: "Rifle",
            type: "npc_feature",
            system: { type: "Weapon", weapon_type: "Rifle", range: [{ type: "Range", val: 5 }] },
          },
          {
            name: "Blade",
            type: "npc_feature",
            system: { type: "Weapon", weapon_type: "Melee", range: [{ type: "Threat", val: 1 }] },
          },
        ]);
        const scene = await g.getDocumentClass("Scene").create({
          name: "Range Checks",
          width: 1500,
          height: 1000,
          grid: { size: 100, type: 1 },
        });
        await scene.view();
        await new Promise(r => setTimeout(r, 1_000));
        const tokens = await Promise.all(
          [
            [gunner, 100, 100],
            [near, 400, 100],
            [far, 900, 100],
          ].map(async ([a, x, y]: any[]) => (await a.getTokenDocument({ x, y })).toObject())
        );
        await scene.createEmbeddedDocuments("Token", tokens);
        await new Promise(r => setTimeout(r, 500));
        return gunner.id;
      });
      expect(gunner).not.toBe("");
    });

    test("a target beyond Range is flagged, one inside isn't", async ({ gm, log }) => {
      const warnings = await attackWarnings(gm, gunner, "Rifle", ["Near Target", "Far Target"]);
      expect(warnings).toEqual(["Far Target is out of range (8 spaces, reach 5)."]);
    });

    test("a melee weapon reaches only its Threat", async ({ gm, log }) => {
      const warnings = await attackWarnings(gm, gunner, "Blade", ["Near Target"]);
      expect(warnings).toEqual(["Near Target is out of range (3 spaces, reach 1)."]);
    });

    test("a wall in the way blocks line of sight", async ({ gm, log }) => {
      const wallId = await gm.evaluate(async () => {
        const g = globalThis as any;
        const [wall] = await g.canvas.scene.createEmbeddedDocuments("Wall", [{ c: [300, 0, 300, 1000] }]);
        await new Promise(r => setTimeout(r, 500));
        return wall.id;
      });
      const warnings = await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      expect(warnings).toEqual(["Near Target is out of line of sight."]);
      await gm.evaluate(id => (globalThis as any).canvas.scene.deleteEmbeddedDocuments("Wall", [id]), wallId);
    });
  });
