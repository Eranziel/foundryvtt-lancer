import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * Build a pilot and an Everest mech from the core data the content spec imported, the way the mech
 * sheet does when a frame is dropped on it. Returns the mech's id.
 */
async function buildMech(gm: Page): Promise<string> {
  return gm.evaluate(async () => {
    const g = globalThis as any;
    const Actor = g.getDocumentClass("Actor");
    const pilot = await Actor.create({
      name: "Smoke Pilot",
      type: "pilot",
      system: { hull: 2, agi: 0, sys: 0, eng: 0 },
    });
    const mech = await Actor.create({ name: "Smoke Everest", type: "mech", system: { pilot: pilot.uuid } });
    // Pilot bonuses pass down to the pilot's active mech, so link both ways as the pilot sheet does
    await pilot.update({ "system.active_mech": mech.uuid });
    const frame = await g.game.lancer.fromLid("mf_standard_pattern_i_everest");
    if (!frame) throw new Error("Everest frame not found: did the content spec run?");
    const [owned] = await mech.createEmbeddedDocuments("Item", [frame.toObject()]);
    await mech.update({ "system.loadout.frame": owned.id });
    await mech.loadoutHelper.resetMounts();
    // Effect passdown from the pilot is asynchronous
    for (let i = 0; i < 20 && mech.system.hull !== 2; i++) await new Promise(r => setTimeout(r, 250));
    const sys = mech.system;
    await mech.update({
      "system.hp.value": sys.hp.max,
      "system.structure.value": sys.structure.max,
      "system.stress.value": sys.stress.max,
    });
    return mech.id;
  });
}

test.describe
  .serial("mech built from core data", () => {
    let mechId = "";

    test("frame and pilot stats flow into the mech", async ({ gm, log }) => {
      mechId = await buildMech(gm);
      const stats = await gm.evaluate(id => {
        const m = (globalThis as any).game.actors.get(id);
        const s = m.system;
        return {
          hp: s.hp.max,
          structure: s.structure.max,
          stress: s.stress.max,
          heat: s.heat.max,
          evasion: s.evasion,
          edef: s.edef,
          speed: s.speed,
          hull: s.hull,
          frame: s.loadout.frame?.value?.name ?? null,
          effects: m.appliedEffects?.map((e: any) => e.name) ?? [],
        };
      }, mechId);
      // Everest: HP 10, evasion 8, e-def 8, speed 4. A level 0 pilot has grit 0, so hull 2 adds 2*2 HP.
      expect(stats.frame).toMatch(/everest/i);
      expect(stats.hp).toBe(14);
      expect(stats.structure).toBe(4);
      expect(stats.stress).toBe(4);
      expect(stats.evasion).toBe(8);
      expect(stats.hull).toBe(2);
    });

    test("mech sheet renders with a frame", async ({ gm, log }) => {
      log.allow(/^License pack not found$/);
      const error = await gm.evaluate(async id => {
        const sheet = (globalThis as any).game.actors.get(id).sheet;
        try {
          await sheet._render(true);
          return sheet.rendered ? null : "not rendered";
        } catch (e: any) {
          return String(e?.stack ?? e);
        } finally {
          await sheet.close();
        }
      }, mechId);
      expect(error).toBeNull();
    });

    /**
     * Start a structure or overheat check the way the sheet does. Both open Lancer's sliding HUD to
     * confirm the roll, so the test clicks its submit button, then waits for the flow to finish.
     */
    async function runCheck(gm: Page, id: string, kind: "structure" | "overheat", setup: Record<string, number>) {
      await gm.evaluate(
        async ({ id, kind, setup }) => {
          const g = globalThis as any;
          const mech = g.game.actors.get(id);
          await mech.update(setup);
          g.__smokeMessages = g.game.messages.size;
          g.__smokeFlow = kind === "structure" ? mech.beginStructureFlow() : mech.beginOverheatFlow();
        },
        { id, kind, setup }
      );
      await gm.locator('button[data-button="submit"]:visible').last().click();
      return gm.evaluate(async id => {
        const g = globalThis as any;
        const ok = await g.__smokeFlow;
        const s = g.game.actors.get(id).system;
        return {
          ok,
          structure: s.structure.value,
          stress: s.stress.value,
          hp: s.hp.value,
          heat: s.heat.value,
          newMessages: g.game.messages.size - g.__smokeMessages,
        };
      }, id);
    }

    test("dropping to 0 HP and checking structure costs one structure", async ({ gm, log }) => {
      const result = await runCheck(gm, mechId, "structure", { "system.hp.value": 0 });
      expect(result.ok).toBe(true);
      expect(result.structure).toBe(3);
      // Structure damage refills HP
      expect(result.hp).toBe(14);
      expect(result.newMessages).toBeGreaterThan(0);
    });

    test("exceeding heat capacity and checking overheat costs one stress", async ({ gm, log }) => {
      const result = await runCheck(gm, mechId, "overheat", { "system.heat.value": 8 });
      expect(result.ok).toBe(true);
      expect(result.stress).toBe(3);
      // Everest heat capacity is 6: the excess carries over
      expect(result.heat).toBe(2);
      expect(result.newMessages).toBeGreaterThan(0);
    });

    test("chat cards follow the GM-only message mode", async ({ gm, log }) => {
      await gm.evaluate(() => (globalThis as any).game.settings.set("core", "messageMode", "gm"));
      try {
        const result = await runCheck(gm, mechId, "structure", { "system.hp.value": 0 });
        expect(result.ok).toBe(true);
        const card = await gm.evaluate(() => {
          const m = (globalThis as any).game.messages.contents.at(-1);
          return { whisper: m.whisper.length, blind: m.blind };
        });
        expect(card.whisper).toBeGreaterThan(0);
      } finally {
        await gm.evaluate(() => (globalThis as any).game.settings.set("core", "messageMode", "public"));
      }
    });
  });
