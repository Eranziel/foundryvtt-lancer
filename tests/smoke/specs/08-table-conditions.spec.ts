import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * Conditions inflicted by structure and overheat outcomes. "Until the end of your next turn" rides on
 * v14's effect expiry, adapted to Lancer's activations, and the HULL/ENGINEERING follow-up checks
 * resolve their outcome once rolled.
 */

/** Apply a table condition the way the structure/overheat flows do, through the registered step. */
async function applyCondition(gm: Page, actorId: string, status: string, untilNextTurnEnd: boolean) {
  await gm.evaluate(
    async ({ actorId, status, untilNextTurnEnd }) => {
      const g = globalThis as any;
      const step = g.game.lancer.flowSteps.get("applyStructureCondition");
      await step({ actor: g.game.actors.get(actorId), data: { condition: { status, untilNextTurnEnd } } });
    },
    { actorId, status, untilNextTurnEnd }
  );
}

/** Whether the actor has the status, and the effect's duration if it does. */
async function conditionState(gm: Page, actorId: string, status: string) {
  return gm.evaluate(
    ({ actorId, status }) => {
      const g = globalThis as any;
      const actor = g.game.actors.get(actorId);
      const effect = actor.effects.find((e: any) => e.statuses.has(status));
      return {
        active: actor.statuses.has(status),
        present: !!effect,
        duration: effect
          ? {
              value: effect._source.duration.value,
              units: effect._source.duration.units,
              expiry: effect.duration.expiry,
            }
          : null,
      };
    },
    { actorId, status }
  );
}

/** Run one combat step (activate, deactivate or next round) and let the turn events settle. */
async function combatStep(gm: Page, action: "activate" | "deactivate" | "nextRound", actorId?: string) {
  await gm.evaluate(
    async ({ action, actorId }) => {
      const g = globalThis as any;
      const combat = g.game.combat;
      const combatant = actorId ? combat.combatants.find((c: any) => c.actorId === actorId) : null;
      if (action === "activate") await combat.activateCombatant(combatant.id);
      else if (action === "deactivate") await combat.deactivateCombatant(combatant.id);
      else await combat.nextRound();
      await new Promise(r => setTimeout(r, 750));
    },
    { action, actorId }
  );
}

/**
 * Confirm the roll HUD opened for this actor. Earlier specs can leave another HUD open underneath, so
 * pick the submit button whose HUD names the actor rather than the last one on screen.
 */
async function confirmHud(gm: Page, actorName: string) {
  const name = actorName.toUpperCase();
  const pick = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button[data-button="submit"]')].find(b => {
      if (!b.offsetParent) return false;
      let el: HTMLElement | null = b;
      for (let i = 0; i < 8 && el; i++, el = el.parentElement) {
        // Stop at the first ancestor holding more than this HUD's own button: it spans other HUDs too
        if (el.querySelectorAll('button[data-button="submit"]').length > 1) return false;
        if (el.textContent?.toUpperCase().includes(name)) return true;
      }
      return false;
    });
  await gm.waitForFunction(pick, name);
  await gm.evaluate(`(${pick})(${JSON.stringify(name)}).click()`);
}

/**
 * The actor's meltdown timer. With `inCombat`, the combatant's actor: the NPC tokens here are
 * unlinked, so the turn hooks count down the token's actor rather than the world one.
 */
async function meltdownTimer(gm: Page, actorId: string, inCombat = false): Promise<number | null> {
  return gm.evaluate(
    ({ id, inCombat }) => {
      const g = globalThis as any;
      const actor = inCombat
        ? g.game.combat.combatants.find((c: any) => c.actorId === id).actor
        : g.game.actors.get(id);
      return actor.system.meltdown_timer ?? null;
    },
    { id: actorId, inCombat }
  );
}

/**
 * Run the Tear Off step for a secondary structure roll of `total`, answering its dialog with
 * `pick` if it asks, and print the card. Returns what was decided and the card's text.
 */
async function tearOff(gm: Page, actorId: string, total: number, pick?: string) {
  await gm.evaluate(
    async ({ actorId, total }) => {
      const g = globalThis as any;
      const roll = await new g.Roll(String(total)).evaluate();
      const state = {
        actor: g.game.actors.get(actorId),
        data: {
          type: "secondary_structure",
          title: total <= 3 ? "Weapon Destruction" : "System Destruction",
          desc: "rolled",
          roll_str: "1d6",
          result: { roll, tt: await roll.getTooltip(), total: String(total) },
        },
      };
      g.__smokeTearOff = (async () => {
        await g.game.lancer.flowSteps.get("resolveTearOff")(state);
        await g.game.lancer.flowSteps.get("printSecondaryStructureCard")(state);
        return state.data;
      })();
    },
    { actorId, total }
  );
  if (pick) {
    await gm.waitForSelector('dialog select[name="choice"]');
    await gm.evaluate(label => {
      const select = document.querySelector<HTMLSelectElement>('dialog select[name="choice"]')!;
      select.value = [...select.options].find(o => o.text === label)!.value;
      document.querySelector<HTMLButtonElement>('dialog button[data-action="destroy"]')!.click();
    }, pick);
  }
  return gm.evaluate(async id => {
    const g = globalThis as any;
    const data = await g.__smokeTearOff;
    const actor = g.game.actors.get(id);
    return {
      destroyed: data.destroyed ?? null,
      desc: data.desc as string,
      items: Object.fromEntries(actor.items.map((i: any) => [i.name, !!i.system.destroyed])),
      stunned: actor.statuses.has("stunned"),
      card: g.game.messages.contents
        .at(-1)
        .content.replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " "),
    };
  }, actorId);
}

// With Lancer Weapon FX enabled, status and turn changes play its animations, and without the JB2A
// pack Sequencer reports each missing file: a missing optional dependency, as in the weapon FX spec.
const MISSING_FX_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

test.describe
  .serial("structure and overheat conditions", () => {
    test.beforeEach(({ log }) => log.allow(MISSING_FX_ASSETS));
    let ally = "";
    let foe = "";

    test("set up a scene and a combat", async ({ gm, log }) => {
      [ally, foe] = await gm.evaluate(async () => {
        const g = globalThis as any;
        const Actor = g.getDocumentClass("Actor");
        const actors = await Actor.create([
          { name: "Cond Ally", type: "npc", prototypeToken: { actorLink: true } },
          { name: "Cond Foe", type: "npc", prototypeToken: { actorLink: true } },
        ]);
        const scene = await g.getDocumentClass("Scene").create({
          name: "Conditions",
          width: 1500,
          height: 1000,
          grid: { size: 100, type: 1 },
        });
        await scene.view();
        await new Promise(r => setTimeout(r, 1_000));
        const tokens = await Promise.all(
          actors.map(async (a: any, i: number) => (await a.getTokenDocument({ x: 300 + i * 400, y: 300 })).toObject())
        );
        await scene.createEmbeddedDocuments("Token", tokens);
        const combat = await g.getDocumentClass("Combat").create({ scene: scene.id, active: true });
        await combat.createEmbeddedDocuments(
          "Combatant",
          scene.tokens.map((t: any) => ({ tokenId: t.id, sceneId: scene.id, actorId: t.actorId }))
        );
        await combat.startCombat();
        return actors.map((a: any) => a.id);
      });
      expect(ally).not.toBe("");
    });

    test("a condition on a mech that hasn't acted ends with its turn this round", async ({ gm, log }) => {
      await combatStep(gm, "activate", ally);
      await applyCondition(gm, foe, "impaired", true);
      expect(await conditionState(gm, foe, "impaired")).toMatchObject({
        active: true,
        duration: { value: 0, units: "rounds", expiry: "turnEnd" },
      });
      // Someone else's turn ending doesn't end it
      await combatStep(gm, "deactivate", ally);
      expect((await conditionState(gm, foe, "impaired")).active).toBe(true);
      await combatStep(gm, "activate", foe);
      expect((await conditionState(gm, foe, "impaired")).active).toBe(true);
      // Its own turn ending does, and the expired effect is removed rather than left switched off
      await combatStep(gm, "deactivate", foe);
      expect(await conditionState(gm, foe, "impaired")).toMatchObject({ active: false, present: false });
    });

    test("a condition taken during its own turn lasts through its next one", async ({ gm, log }) => {
      await combatStep(gm, "nextRound");
      await combatStep(gm, "activate", foe);
      await applyCondition(gm, foe, "stunned", true);
      expect((await conditionState(gm, foe, "stunned")).duration).toMatchObject({ value: 1 });
      await combatStep(gm, "deactivate", foe);
      expect((await conditionState(gm, foe, "stunned")).active).toBe(true);
      await combatStep(gm, "nextRound");
      await combatStep(gm, "activate", foe);
      expect((await conditionState(gm, foe, "stunned")).active).toBe(true);
      await combatStep(gm, "deactivate", foe);
      expect((await conditionState(gm, foe, "stunned")).present).toBe(false);
    });

    test("a mech that already acted this round keeps it through next round's turn", async ({ gm, log }) => {
      // The foe acted in the previous test; the ally hasn't this round
      await combatStep(gm, "activate", ally);
      await applyCondition(gm, foe, "impaired", true);
      expect((await conditionState(gm, foe, "impaired")).duration).toMatchObject({ value: 1 });
      await combatStep(gm, "deactivate", ally);
      await combatStep(gm, "nextRound");
      expect((await conditionState(gm, foe, "impaired")).active).toBe(true);
      await combatStep(gm, "activate", foe);
      await combatStep(gm, "deactivate", foe);
      expect((await conditionState(gm, foe, "impaired")).present).toBe(false);
    });

    test("conditions that last until cleared, or are set by hand, are left alone", async ({ gm, log }) => {
      await applyCondition(gm, ally, "exposed", false);
      expect(await conditionState(gm, ally, "exposed")).toMatchObject({ active: true, duration: { value: null } });
      // A status the GM set by hand isn't given an end by a later outcome
      await gm.evaluate(
        id => (globalThis as any).game.actors.get(id).toggleStatusEffect("impaired", { active: true }),
        ally
      );
      await applyCondition(gm, ally, "impaired", true);
      expect((await conditionState(gm, ally, "impaired")).duration).toMatchObject({ value: null });
      await gm.evaluate(async id => {
        const a = (globalThis as any).game.actors.get(id);
        await a.toggleStatusEffect("impaired", { active: false });
        await a.toggleStatusEffect("exposed", { active: false });
      }, ally);
    });

    /**
     * Click a check button like the one a Direct Hit or Meltdown card carries, confirm the roll in
     * the HUD, and return the actor's state and the check card's effect text.
     */
    async function rollCheckFromCard(gm: Page, actorId: string, check: string, outcome: string, d20: number) {
      const messageId = await gm.evaluate(
        async ({ actorId, check, outcome, d20 }) => {
          const g = globalThis as any;
          const actor = g.game.actors.get(actorId);
          await actor.update({ "system.structure.value": actor.system.structure.max, "system.hp.value": 5 });
          // Pin the d20: a 20 passes whatever the stat, a 1 fails unless the stat is 9 or more
          g.__smokeRandom ??= g.CONFIG.Dice.randomUniform;
          const r = (d20 - 0.5) / 20;
          g.CONFIG.Dice.randomUniform = () => r;
          // Core may map the random number to faces either way round; check with a test roll
          if ((await new g.Roll("1d20").evaluate()).total !== d20) g.CONFIG.Dice.randomUniform = () => 1 - r;
          const message = await g.getDocumentClass("ChatMessage").create({
            content: `<a class="flow-button lancer-button" data-flow-type="check" data-check-type="${check}" data-check-outcome="${outcome}" data-actor-id="${actor.uuid}">CHECK</a>`,
          });
          return message.id;
        },
        { actorId, check, outcome, d20 }
      );
      // The card's handler is bound when the message renders; click it in place (the chat log may be scrolled)
      await gm.waitForSelector(`[data-message-id="${messageId}"] .flow-button`, { state: "attached" });
      await gm.evaluate(id => {
        const buttons = document.querySelectorAll<HTMLElement>(`[data-message-id="${id}"] .flow-button`);
        buttons[buttons.length - 1].click();
      }, messageId);
      await confirmHud(gm, await gm.evaluate(id => (globalThis as any).game.actors.get(id).name, actorId));
      // Wait for the check's card, which is posted after the outcome is applied
      await gm.waitForFunction(id => {
        const g = globalThis as any;
        const messages = g.game.messages.contents;
        return messages.at(-1)?.id !== id && /CHECK ::/.test(messages.at(-1)?.content.replace(/<[^>]+>/g, " ") ?? "");
      }, messageId);
      return gm.evaluate(id => {
        const g = globalThis as any;
        g.CONFIG.Dice.randomUniform = g.__smokeRandom;
        const actor = g.game.actors.get(id);
        const card = g.game.messages.contents.at(-1);
        return {
          structure: actor.system.structure.value,
          stunned: actor.statuses.has("stunned"),
          exposed: actor.statuses.has("exposed"),
          effect: card.content
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
          effects: actor.effects.map((e: any) => `${e.name}:${e._source.duration.value}:${e.duration.expired}`),
          combat: { round: g.game.combat?.round, current: g.game.combat?.combatant?.name ?? null },
        };
      }, actorId);
    }

    test("passing the HULL check after a Direct Hit stuns the mech", async ({ gm, log }) => {
      const result = await rollCheckFromCard(gm, ally, "hull", "structureDirectHit", 20);
      expect(result.structure).toBeGreaterThan(0);
      expect(result.stunned, JSON.stringify(result)).toBe(true);
      expect(result.effect).toContain("STUNNED until the end of its next turn");
    });

    test("failing the HULL check after a Direct Hit destroys the mech", async ({ gm, log }) => {
      const result = await rollCheckFromCard(gm, foe, "hull", "structureDirectHit", 1);
      expect(result.structure).toBe(0);
      expect(result.stunned).toBe(false);
      expect(result.effect).toContain("destroyed");
    });

    test("passing the ENGINEERING check after a Meltdown exposes the mech", async ({ gm, log }) => {
      const result = await rollCheckFromCard(gm, ally, "eng", "meltdownEngineering", 20);
      expect(result.exposed).toBe(true);
      expect(result.effect).toContain("EXPOSED");
    });

    test("failing the ENGINEERING check after a Meltdown starts the meltdown countdown", async ({ gm, log }) => {
      const result = await rollCheckFromCard(gm, foe, "eng", "meltdownEngineering", 1);
      expect(result.exposed).toBe(false);
      expect(result.effect).toContain("reactor melts down");
      expect(result.effect).toContain("RETRY ENGINEERING");
      expect(await meltdownTimer(gm, foe)).toBeGreaterThanOrEqual(1);
    });

    test("passing the retried ENGINEERING check prevents the meltdown", async ({ gm, log }) => {
      const result = await rollCheckFromCard(gm, foe, "eng", "preventMeltdown", 20);
      expect(result.effect).toContain("prevented");
      expect(await meltdownTimer(gm, foe)).toBeNull();
    });

    test("Tear Off asks which weapon is destroyed and marks it", async ({ gm, log }) => {
      await gm.evaluate(async id => {
        const actor = (globalThis as any).game.actors.get(id);
        await actor.createEmbeddedDocuments("Item", [
          { name: "Rifle", type: "npc_feature", system: { type: "Weapon" } },
          { name: "Cannon", type: "npc_feature", system: { type: "Weapon" } },
          { name: "Shield", type: "npc_feature", system: { type: "System" } },
          { name: "Hide", type: "npc_feature", system: { type: "Trait" } },
        ]);
      }, ally);
      const result = await tearOff(gm, ally, 2, "Cannon");
      expect(result.destroyed).toBe("Cannon");
      expect(result.items).toMatchObject({ Rifle: false, Cannon: true, Shield: false, Hide: false });
      expect(result.card).toContain("Destroyed: Cannon");
    });

    test("Tear Off takes the only valid system without asking", async ({ gm, log }) => {
      const result = await tearOff(gm, ally, 5);
      expect(result.destroyed).toBe("Shield");
      expect(result.items).toMatchObject({ Shield: true, Hide: false });
    });

    test("Tear Off with no systems left destroys a weapon instead", async ({ gm, log }) => {
      const result = await tearOff(gm, ally, 6);
      expect(result.destroyed).toBe("Rifle");
      expect(result.desc).toContain("No valid systems remain");
    });

    test("Tear Off with nothing left becomes a Direct Hit", async ({ gm, log }) => {
      await gm.evaluate(id => (globalThis as any).game.actors.get(id).update({ "system.structure.value": 3 }), ally);
      const result = await tearOff(gm, ally, 1);
      expect(result.destroyed).toBeNull();
      expect(result.desc).toContain("becomes a DIRECT HIT");
      expect(result.stunned).toBe(true);
      await gm.evaluate(
        id => (globalThis as any).game.actors.get(id).toggleStatusEffect("stunned", { active: false }),
        ally
      );
    });

    test("a meltdown at the end of the next turn goes off then", async ({ gm, log }) => {
      await combatStep(gm, "nextRound");
      await gm.evaluate(async id => {
        const g = globalThis as any;
        const actor = g.game.combat.combatants.find((c: any) => c.actorId === id).actor;
        await actor.update({ "system.structure.value": 1, "system.hp.value": 5, "system.stress.value": 1 });
        const step = g.game.lancer.flowSteps.get("applyStructureCondition");
        await step({ actor, data: { condition: { meltdown: 1 } } });
      }, foe);
      expect(await meltdownTimer(gm, foe, true)).toBe(1);
      // Someone else's turn doesn't count
      await combatStep(gm, "activate", ally);
      await combatStep(gm, "deactivate", ally);
      expect(await meltdownTimer(gm, foe, true)).toBe(1);
      await combatStep(gm, "activate", foe);
      expect(await meltdownTimer(gm, foe, true)).toBe(0);
      await combatStep(gm, "deactivate", foe);
      const state = await gm.evaluate(id => {
        const g = globalThis as any;
        const actor = g.game.combat.combatants.find((c: any) => c.actorId === id).actor;
        const card = g.game.messages.contents.findLast((m: any) => m.content.includes("meltdownDamage"));
        return {
          name: actor.name as string,
          timer: actor.system.meltdown_timer ?? null,
          structure: actor.system.structure.value,
          hp: actor.system.hp.value,
          card: card?.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") ?? "",
        };
      }, foe);
      expect(state).toMatchObject({ timer: null, structure: 0, hp: 0 });
      // Which of the two actors got which name depends on creation order, so read it
      expect(state.card.toUpperCase()).toContain(`REACTOR MELTDOWN: ${state.name.toUpperCase()}`);
      expect(state.card).toContain("BURST 2");
    });

    test("the meltdown's damage is rolled against everything in BURST 2", async ({ gm, log }) => {
      const before = await gm.evaluate(() => (globalThis as any).game.messages.size);
      // Bring the ally within 2 of the foe
      await gm.evaluate(async id => {
        const g = globalThis as any;
        const token = g.canvas.scene.tokens.find((t: any) => t.actorId === id);
        await token.update({ x: 500 }, { animate: false });
        await new Promise(r => setTimeout(r, 500));
      }, ally);
      await gm.evaluate(() => {
        const g = globalThis as any;
        const id = g.game.messages.contents.findLast((m: any) => m.content.includes("meltdownDamage")).id;
        document.querySelector<HTMLElement>(`[data-message-id="${id}"] [data-flow-type="meltdownDamage"]`)!.click();
      });
      // The damage HUD opens with everything in the burst targeted
      await confirmHud(gm, await gm.evaluate(id => (globalThis as any).game.actors.get(id).name, foe));
      await gm.waitForFunction(n => (globalThis as any).game.messages.size > n, before, { timeout: 15_000 });
      const card = await gm.evaluate(() =>
        (globalThis as any).game.messages.contents
          .at(-1)
          .content.replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
      );
      expect(card).toContain("Reactor Meltdown");
      expect(card).toContain(await gm.evaluate(id => (globalThis as any).game.actors.get(id).name, ally));
    });

    test("a check without an outcome changes nothing", async ({ gm, log }) => {
      const before = await conditionState(gm, ally, "stunned");
      await gm.evaluate(async id => {
        const g = globalThis as any;
        g.__smokeFlow = g.game.actors.get(id).beginStatFlow("system.hull");
      }, ally);
      await confirmHud(gm, "Cond Ally");
      await gm.evaluate(() => (globalThis as any).__smokeFlow);
      expect(await conditionState(gm, ally, "stunned")).toEqual(before);
    });
  });
