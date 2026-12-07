import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * The attack HUD warns about targets beyond the attack's reach or out of line of sight. The warning
 * doesn't stop the roll.
 */

// With Lancer Weapon FX enabled, Sequencer reports each missing JB2A file
const MISSING_FX_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

/** The single target's cover as the HUD last showed it (0 none, 1 soft, 2 hard). */
let lastCover: number | null = null;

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
  lastCover = await gm.evaluate(() => {
    const checked = document.querySelector<HTMLInputElement>("#accdiff-hud .lancer-cover-radio input:checked");
    return checked ? Number(checked.value) : null;
  });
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

    /** Put one cover region on the scene (replacing any), as grid cells [i0, j0, i1, j1] inclusive. */
    async function setCover(gm: Page, cells: number[] | null, cover = "hard", size: number | null = null) {
      await gm.evaluate(
        async ({ cells, cover, size }) => {
          const g = globalThis as any;
          const scene = g.canvas.scene;
          await scene.deleteEmbeddedDocuments(
            "Region",
            scene.regions.map((r: any) => r.id)
          );
          if (cells) {
            const [i0, j0, i1, j1] = cells;
            await scene.createEmbeddedDocuments("Region", [
              {
                name: "Cover",
                shapes: [
                  {
                    type: "rectangle",
                    x: i0 * 100,
                    y: j0 * 100,
                    width: (i1 - i0 + 1) * 100,
                    height: (j1 - j0 + 1) * 100,
                  },
                ],
                behaviors: [{ type: "cover", system: { cover, size } }],
              },
            ]);
          }
          await new Promise(r => setTimeout(r, 300));
        },
        { cells, cover, size }
      );
    }

    async function moveGunner(gm: Page, x: number, y: number) {
      await gm.evaluate(
        async ({ id, x, y }) => {
          const g = globalThis as any;
          const token = g.canvas.scene.tokens.find((t: any) => t.actorId === id);
          await token.update({ x, y }, { animate: false });
          await new Promise(r => setTimeout(r, 300));
        },
        { id: gunner, x, y }
      );
    }

    test("a target next to hard cover between it and the attacker has hard cover", async ({ gm, log }) => {
      // A wall of cover one column west of the near target (which stands at 4,1)
      await setCover(gm, [3, 0, 3, 2]);
      await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      expect(lastCover).toBe(2);
    });

    test("a flanking attacker denies hard cover", async ({ gm, log }) => {
      await moveGunner(gm, 400, 500);
      await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      expect(lastCover).toBe(0);
      await moveGunner(gm, 100, 100);
    });

    test("hard cover the target isn't next to only gives soft cover", async ({ gm, log }) => {
      await attackWarnings(gm, gunner, "Rifle", ["Far Target"]);
      expect(lastCover).toBe(1);
    });

    test("soft cover on the line gives soft cover", async ({ gm, log }) => {
      await setCover(gm, [3, 0, 3, 2], "soft");
      await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      expect(lastCover).toBe(1);
    });

    test("cover too small for the target gives it only soft cover", async ({ gm, log }) => {
      await setCover(gm, [3, 0, 3, 2], "hard", 0.5);
      await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      expect(lastCover).toBe(1);
    });

    test("an attacker can shoot over cover its size or smaller next to it", async ({ gm, log }) => {
      await setCover(gm, [3, 0, 3, 2], "hard", 1);
      await moveGunner(gm, 200, 100);
      await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      expect(lastCover).toBe(0);
      await moveGunner(gm, 100, 100);
    });

    test("melee attacks ignore cover", async ({ gm, log }) => {
      await setCover(gm, [3, 0, 3, 2]);
      await attackWarnings(gm, gunner, "Blade", ["Near Target"]);
      expect(lastCover).toBe(null);
      await setCover(gm, null);
    });

    /** Put a token on the scene (a fresh actor of the given type), returning its id; null clears them. */
    async function coverToken(
      gm: Page,
      spec: {
        name: string;
        type: string;
        system?: object;
        x: number;
        y: number;
        size?: number;
        disposition?: number;
        features?: string[];
        defeated?: boolean;
      }
    ): Promise<string> {
      return gm.evaluate(async spec => {
        const g = globalThis as any;
        const actor = await g
          .getDocumentClass("Actor")
          .create({ name: spec.name, type: spec.type, system: spec.system ?? {} });
        if (spec.features?.length) {
          await actor.createEmbeddedDocuments(
            "Item",
            spec.features.map((name: string) => ({ name, type: "npc_feature", system: { type: "Trait" } }))
          );
        }
        const data = (
          await actor.getTokenDocument({
            x: spec.x,
            y: spec.y,
            ...(spec.size
              ? { width: spec.size, height: spec.size, flags: { lancer: { manual_token_size: true } } }
              : {}),
            ...(spec.disposition !== undefined ? { disposition: spec.disposition } : {}),
          })
        ).toObject();
        const [token] = await g.canvas.scene.createEmbeddedDocuments("Token", [data]);
        if (spec.defeated)
          await token.actor.toggleStatusEffect(g.CONFIG.specialStatusEffects.DEFEATED, { active: true, overlay: true });
        await new Promise(r => setTimeout(r, 300));
        return token.id;
      }, spec);
    }

    async function removeToken(gm: Page, id: string) {
      await gm.evaluate(id => (globalThis as any).canvas.scene.deleteEmbeddedDocuments("Token", [id]), id);
    }

    async function nearCover(gm: Page) {
      await attackWarnings(gm, gunner, "Rifle", ["Near Target"]);
      return lastCover;
    }

    test("a Jericho cover section is hard cover", async ({ gm, log }) => {
      const id = await coverToken(gm, {
        name: "Jericho Deployable Cover",
        type: "deployable",
        system: { lid: "dep_jericho_deployable_cover", stats: { size: 1 } },
        x: 300,
        y: 100,
      });
      expect(await nearCover(gm)).toBe(2);
      await removeToken(gm, id);
    });

    test("other characters don't give cover, but their wrecks do", async ({ gm, log }) => {
      const id = await coverToken(gm, { name: "Bystander", type: "npc", x: 300, y: 100 });
      expect(await nearCover(gm)).toBe(0);
      await removeToken(gm, id);
      const wreck = await coverToken(gm, { name: "Wreck", type: "npc", x: 300, y: 100, defeated: true });
      expect(await nearCover(gm)).toBe(2);
      await removeToken(gm, wreck);
    });

    test("a GUARDIAN is hard cover for its allies only", async ({ gm, log }) => {
      const near = await gm.evaluate(
        () => (globalThis as any).canvas.scene.tokens.find((t: any) => t.name === "Near Target").disposition
      );
      const ally = await coverToken(gm, {
        name: "Bulwark",
        type: "npc",
        features: ["Guardian"],
        x: 300,
        y: 100,
        disposition: near,
      });
      expect(await nearCover(gm)).toBe(2);
      await removeToken(gm, ally);
      const other = await coverToken(gm, {
        name: "Bulwark",
        type: "npc",
        features: ["Guardian"],
        x: 300,
        y: 100,
        disposition: -near || 1,
      });
      expect(await nearCover(gm)).toBe(0);
      await removeToken(gm, other);
    });

    test("a Deployable Shield gives soft cover to allies within Burst 2", async ({ gm, log }) => {
      const near = await gm.evaluate(
        () => (globalThis as any).canvas.scene.tokens.find((t: any) => t.name === "Near Target").disposition
      );
      const system = { lid: "dep_deployable_shield_(reserve)" };
      const ally = await coverToken(gm, {
        name: "Deployable Shield (Reserve)",
        type: "deployable",
        system,
        x: 600,
        y: 300,
        disposition: near,
      });
      expect(await nearCover(gm)).toBe(1);
      await removeToken(gm, ally);
      const other = await coverToken(gm, {
        name: "Deployable Shield (Reserve)",
        type: "deployable",
        system,
        x: 600,
        y: 300,
        disposition: -near || 1,
      });
      expect(await nearCover(gm)).toBe(0);
      await removeToken(gm, other);
    });

    test("a Portable Bunker gives hard cover to those inside against attacks from outside", async ({ gm, log }) => {
      const id = await coverToken(gm, {
        name: "Portable Bunker",
        type: "deployable",
        system: { lid: "dep_portable_bunker" },
        x: 300,
        y: 0,
        size: 4,
      });
      expect(await nearCover(gm)).toBe(2);
      await removeToken(gm, id);
    });
  });
