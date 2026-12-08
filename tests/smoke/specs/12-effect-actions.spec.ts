import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * Effects on attack and system cards: what a weapon inflicts on a hit gets an Apply button per hit
 * target, a save it calls for gets a save button that applies the condition on a failure, and a
 * system's saves are offered to the user's targets. Grunts are destroyed by anyone else's heat.
 */

// With Lancer Weapon FX enabled, Sequencer reports each missing JB2A file
const MISSING_FX_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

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

/** Target one token by actor name, start a feature's flow, and wait for its card. */
async function useFeature(gm: Page, feature: string, how: "attack" | "system", target: string) {
  const before = await gm.evaluate(() => (globalThis as any).game.messages.size);
  await gm.evaluate(
    ({ feature, how, target }) => {
      const g = globalThis as any;
      for (const t of g.canvas.tokens.placeables) t.setTarget(t.name === target, { releaseOthers: false });
      const item = g.game.actors.getName("Effect Attacker").items.getName(feature);
      g.__smokeFlow = how === "attack" ? item.beginWeaponAttackFlow() : item.beginSystemFlow();
    },
    { feature, how, target }
  );
  if (how === "attack") {
    await gm.waitForSelector("#accdiff-hud", { state: "visible" });
    await gm.evaluate(() =>
      document.querySelector<HTMLButtonElement>('#accdiff-hud button[data-button="submit"]')!.click()
    );
  }
  await gm.waitForFunction(n => (globalThis as any).game.messages.size > n, before, { timeout: 15_000 });
  return gm.evaluate(() => {
    const m = (globalThis as any).game.messages.contents.at(-1);
    const section = m.content.match(/lancer-effect-actions[\s\S]*$/)?.[0] ?? "";
    return {
      id: m.id as string,
      text: section.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
      applies: (section.match(/data-flow-type="applyCondition"/g) ?? []).length,
      saves: (section.match(/data-flow-type="effectSave"/g) ?? []).length,
    };
  });
}

async function click(gm: Page, messageId: string, flowType: string) {
  await gm.waitForSelector(`[data-message-id="${messageId}"] [data-flow-type="${flowType}"]`, { state: "attached" });
  await gm.evaluate(
    ({ messageId, flowType }) =>
      document.querySelector<HTMLElement>(`[data-message-id="${messageId}"] [data-flow-type="${flowType}"]`)!.click(),
    { messageId, flowType }
  );
}

async function statuses(gm: Page, name: string): Promise<string[]> {
  return gm.evaluate(
    name => [...(globalThis as any).canvas.scene.tokens.getName(name).actor.statuses].sort(),
    name
  );
}

/** Roll the save button on a card for the target, with the d20 pinned; returns the save card's text. */
async function rollSave(gm: Page, messageId: string, target: string, d20: number) {
  const before = await gm.evaluate(() => (globalThis as any).game.messages.size);
  await pinD20(gm, d20);
  await click(gm, messageId, "effectSave");
  await confirmHud(gm, target);
  await gm.waitForFunction(n => (globalThis as any).game.messages.size > n, before, { timeout: 15_000 });
  await unpinD20(gm);
  return gm.evaluate(() =>
    (globalThis as any).game.messages.contents
      .at(-1)
      .content.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
  );
}

test.describe
  .serial("effect actions", () => {
    test.beforeEach(({ log }) => log.allow(MISSING_FX_ASSETS));

    test("set up an NPC with effects and targets", async ({ gm, log }) => {
      await gm.evaluate(async () => {
        const g = globalThis as any;
        const Actor = g.getDocumentClass("Actor");
        const [attacker] = await Actor.create([
          { name: "Effect Attacker", type: "npc", prototypeToken: { actorLink: true } },
          { name: "Effect Target", type: "npc", prototypeToken: { actorLink: true } },
          { name: "Effect Grunt", type: "npc", prototypeToken: { actorLink: true } },
        ]);
        const weapon = (name: string, on_hit: string) => ({
          name,
          type: "npc_feature",
          system: {
            type: "Weapon",
            weapon_type: "Rifle",
            range: [{ type: "Range", val: 5 }],
            damage: [[{ type: "Kinetic", val: "1" }], [{ type: "Kinetic", val: "1" }], [{ type: "Kinetic", val: "1" }]],
            on_hit,
          },
        });
        await attacker.createEmbeddedDocuments("Item", [
          weapon("Stun Rifle", "<p>The target is Impaired until the end of their next turn.</p>"),
          weapon("Slam Cannon", "<p>The target must succeed on a HULL save or be knocked Prone.</p>"),
          {
            name: "Snare Field",
            type: "npc_feature",
            system: {
              type: "System",
              effect:
                "<p>Choose a character within Range 5: they must succeed on a SYSTEMS save or become Slowed and Jammed until the end of their next turn. This NPC becomes Exposed.</p>",
            },
          },
        ]);
        const scene = await g.getDocumentClass("Scene").create({
          name: "Effects",
          width: 1500,
          height: 1000,
          grid: { size: 100, type: 1 },
        });
        await scene.view();
        await new Promise(r => setTimeout(r, 1_000));
        const tokens = await Promise.all(
          ["Effect Attacker", "Effect Target", "Effect Grunt"].map(async (name, i) =>
            (await g.game.actors.getName(name).getTokenDocument({ x: 300 + i * 200, y: 300 })).toObject()
          )
        );
        await scene.createEmbeddedDocuments("Token", tokens);
        for (let i = 0; i < 20 && scene.tokens.some((t: any) => !t.object); i++) {
          await new Promise(r => setTimeout(r, 100));
        }
      });
    });

    test("a weapon's on-hit condition gets an Apply button for the target it hit", async ({ gm, log }) => {
      await pinD20(gm, 20);
      const card = await useFeature(gm, "Stun Rifle", "attack", "Effect Target");
      await unpinD20(gm);
      expect(card.applies).toBe(1);
      expect(card.text).toContain("Effect Target");
      expect(card.text).toContain("Impaired until the end of their next turn");
      expect(await statuses(gm, "Effect Target")).not.toContain("impaired");
      await click(gm, card.id, "applyCondition");
      await gm.waitForFunction(() =>
        (globalThis as any).canvas.scene.tokens.getName("Effect Target").actor.statuses.has("impaired")
      );
    });

    test("a missed attack offers nothing", async ({ gm, log }) => {
      await pinD20(gm, 1);
      const card = await useFeature(gm, "Stun Rifle", "attack", "Effect Target");
      await unpinD20(gm);
      expect(card).toMatchObject({ applies: 0, saves: 0 });
    });

    test("a weapon's on-hit save, failed, knocks the target Prone", async ({ gm, log }) => {
      await pinD20(gm, 20);
      const card = await useFeature(gm, "Slam Cannon", "attack", "Effect Target");
      expect(card).toMatchObject({ applies: 0, saves: 1 });
      expect(card.text).toContain("HULL save");
      const result = await rollSave(gm, card.id, "Effect Target", 1);
      expect(result).toContain("Failed");
      expect(await statuses(gm, "Effect Target")).toContain("prone");
    });

    test("a system's save is offered to the user's targets, and its self effect isn't", async ({ gm, log }) => {
      const card = await useFeature(gm, "Snare Field", "system", "Effect Target");
      expect(card).toMatchObject({ applies: 0, saves: 1 });
      expect(card.text).toContain("SYSTEMS save");
      expect(card.text).not.toContain("Exposed");
      await rollSave(gm, card.id, "Effect Target", 1);
      const now = await statuses(gm, "Effect Target");
      expect(now).toContain("slow");
      expect(now).toContain("jammed");
      // A passed save inflicts nothing
      await gm.evaluate(async () => {
        const actor = (globalThis as any).canvas.scene.tokens.getName("Effect Target").actor;
        for (const s of ["slow", "jammed"]) await actor.toggleStatusEffect(s, { active: false });
      });
      const again = await useFeature(gm, "Snare Field", "system", "Effect Target");
      expect(await rollSave(gm, again.id, "Effect Target", 20)).toContain("Saved");
      expect(await statuses(gm, "Effect Target")).not.toContain("slow");
    });

    test("a Grunt is destroyed by someone else's heat, not its own", async ({ gm, log }) => {
      const hit = (source: string) =>
        gm.evaluate(async source => {
          const g = globalThis as any;
          const grunt = g.canvas.scene.tokens.getName("Effect Grunt").actor;
          const damage = { Kinetic: 0, Energy: 0, Explosive: 0, Burn: 0, Heat: 1, Variable: 0 };
          await grunt.damageCalc(damage, { source: g.game.actors.getName(source).uuid });
          return { hp: grunt.system.hp.value, structure: grunt.system.structure.value };
        }, source);
      const before = await gm.evaluate(async () => {
        const g = globalThis as any;
        const grunt = g.canvas.scene.tokens.getName("Effect Grunt").actor;
        await grunt.createEmbeddedDocuments("Item", [{ name: "Grunt", type: "npc_template" }]);
        await grunt.update({ "system.hp.value": 1, "system.structure.value": 1 });
        return { hp: grunt.system.hp.value, structure: grunt.system.structure.value };
      });
      expect(before).toEqual({ hp: 1, structure: 1 });
      // Its own heat: no harm beyond the heat
      expect(await hit("Effect Grunt")).toEqual(before);
      // Someone else's: destroyed
      expect(await hit("Effect Attacker")).toEqual({ hp: 0, structure: 0 });
      const card = await gm.evaluate(() => (globalThis as any).game.messages.contents.at(-1).content);
      expect(card).toContain("is a Grunt");
    });
  });
