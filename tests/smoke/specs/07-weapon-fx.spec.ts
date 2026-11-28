import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

const MODULE = "lancer-weapon-fx";
const ENABLED = (process.env.SMOKE_ENABLED_MODULES ?? "").split(",").includes(MODULE);
// Without the JB2A asset pack the effect files are missing, and Sequencer reports each one. That
// is a missing optional dependency, not a code failure.
const MISSING_ASSETS =
  /jb2a|could not find|not found in database|Sequencer \| Database|reading 'baseTexture'\)[\s\S]*sequencer\.js/i;

/**
 * Put the framed mech from the mech spec on the combat scene, armed with an Assault Rifle and
 * targeting the foe token. Returns the ids the tests need.
 */
async function armMechOnScene(gm: Page) {
  return gm.evaluate(async () => {
    const g = globalThis as any;
    const mech = g.game.actors.find((a: any) => a.type === "mech" && a.name === "Smoke Everest");
    if (!mech) throw new Error("Smoke Everest not found: did the mech spec run?");
    const scene = g.game.scenes.getName("Smoke Scene");
    if (!scene) throw new Error("Smoke Scene not found: did the combat spec run?");
    await scene.view();
    await new Promise(r => setTimeout(r, 1_000));

    let token = scene.tokens.find((t: any) => t.actorId === mech.id);
    if (!token) {
      const data = (await mech.getTokenDocument({ x: 500, y: 800, disposition: 1 })).toObject();
      [token] = await scene.createEmbeddedDocuments("Token", [data]);
    }
    let weapon = mech.items.find((i: any) => i.system.lid === "mw_assault_rifle");
    if (!weapon) {
      const rifle = await g.game.lancer.fromLid("mw_assault_rifle");
      [weapon] = await mech.createEmbeddedDocuments("Item", [rifle.toObject()]);
    }
    // Wait for the canvas objects to exist, then target the foe
    for (let i = 0; i < 20 && !token.object; i++) await new Promise(r => setTimeout(r, 100));
    const foe = scene.tokens.find((t: any) => t.name === "Smoke Foe");
    g.game.user.targets.forEach((t: any) => t.setTarget(false, { releaseOthers: false }));
    foe.object.setTarget(true, { releaseOthers: true });
    return { mechId: mech.id, weaponId: weapon.id, tokenId: token.id };
  });
}

/** Count Sequencer sequences played while `action` runs in the page. */
async function countSequences(gm: Page, start: string, ids: { mechId: string; weaponId: string }) {
  await gm.evaluate(
    ({ start, ids }) => {
      const g = globalThis as any;
      g.__smokePlays = 0;
      const proto = g.Sequence?.prototype;
      if (proto && !proto.__smokeWrapped) {
        const play = proto.play;
        proto.play = function (...args: unknown[]) {
          g.__smokePlays = (g.__smokePlays ?? 0) + 1;
          return play.apply(this, args);
        };
        proto.__smokeWrapped = true;
      }
      const mech = g.game.actors.get(ids.mechId);
      const weapon = mech.items.get(ids.weaponId);
      g.__smokeFlow = start === "attack" ? weapon.beginWeaponAttackFlow() : mech.beginStructureFlow();
    },
    { start, ids }
  );
}

test.describe
  .serial("Lancer Weapon FX", () => {
    test.skip(!ENABLED, `${MODULE} is not enabled for this run`);
    let ids = { mechId: "", weaponId: "", tokenId: "" };

    test("Sequencer and the Weapon FX API are available", async ({ gm, log }) => {
      const api = await gm.evaluate(() => {
        const g = globalThis as any;
        return {
          sequencer: typeof g.Sequence,
          sequencerReady: !!g.Sequencer,
          moduleApi: Object.keys(g.game.modules.get("lancer-weapon-fx")?.api ?? {}),
        };
      });
      expect(api.sequencer).toBe("function");
      expect(api.sequencerReady).toBe(true);
    });

    test("the Effects Manager opens", async ({ gm, log }) => {
      const error = await gm.evaluate(async () => {
        const g = globalThis as any;
        const menu = g.game.settings.menus.get("lancer-weapon-fx.effectsManagerMenu");
        if (!menu) return "Effects Manager menu not registered";
        const app = new menu.type();
        try {
          if (typeof app._render === "function" && !app.constructor.DEFAULT_OPTIONS) await app._render(true);
          else await app.render({ force: true });
          return app.rendered ? null : "not rendered";
        } catch (e: any) {
          return String(e?.stack ?? e);
        } finally {
          await app.close?.();
        }
      });
      expect(error).toBeNull();
      // Opening the manager starts the module's "Creating Effects" tour; close it so it does not
      // cover later tests
      const exit = gm.locator('#tooltip [data-action="exit"], .tour [data-action="exit"]').first();
      if (await exit.isVisible().catch(() => false)) await exit.click();
      await gm.evaluate(async () => {
        const Tour = (globalThis as any).foundry.nue.Tour;
        await (Tour.tourInProgress ?? Tour.activeTour)?.exit?.();
      });
      await expect(gm.getByText("Creating Effects")).toBeHidden();
    });

    test("the Effects Manager import dialog opens", async ({ gm, log }) => {
      const error = await gm.evaluate(async () => {
        const g = globalThis as any;
        const app = new (g.game.settings.menus.get("lancer-weapon-fx.effectsManagerMenu").type)();
        try {
          await app._handleClick_import(new Event("click"));
          await new Promise(r => setTimeout(r, 500));
          const dialog = [...document.querySelectorAll(".app, .application")].find(e =>
            /Import Custom Effects/i.test(e.textContent ?? "")
          );
          if (!dialog?.querySelector('input[type="file"]')) return "import dialog with a file input did not open";
          return null;
        } catch (e: any) {
          return String(e?.stack ?? e);
        } finally {
          for (const w of Object.values(g.ui.windows) as any[]) await w.close();
        }
      });
      expect(error).toBeNull();
    });

    test("a weapon attack plays its effect", async ({ gm, log }) => {
      log.allow(MISSING_ASSETS);
      ids = await armMechOnScene(gm);
      await countSequences(gm, "attack", ids);
      // The accuracy HUD slides in and never settles for Playwright's stability check; click directly
      await expect(gm.locator("#accdiff-hud")).toBeVisible();
      await gm.evaluate(() =>
        document.querySelector<HTMLButtonElement>('#accdiff-hud button[data-button="submit"]')!.click()
      );
      const result = await gm.evaluate(async () => {
        const g = globalThis as any;
        const before = g.game.messages.size;
        // beginWeaponAttackFlow resolves to nothing; the attack card shows it completed
        await g.__smokeFlow;
        // Effects run from a postFlow hook after the flow resolves
        await new Promise(r => setTimeout(r, 2_000));
        const card = g.game.messages.contents.at(-1);
        return { card: card?.content?.includes("Assault Rifle") ?? false, plays: g.__smokePlays, before };
      });
      expect(result.card).toBe(true);
      expect(result.plays).toBeGreaterThan(0);
    });

    test("a structure check on a mech with a token plays its effect", async ({ gm, log }) => {
      log.allow(MISSING_ASSETS);
      await gm.evaluate(id => (globalThis as any).game.actors.get(id).update({ "system.hp.value": 0 }), ids.mechId);
      await countSequences(gm, "structure", ids);
      await gm.waitForFunction(() =>
        [...document.querySelectorAll<HTMLButtonElement>('button[data-button="submit"]')].some(b => b.offsetParent)
      );
      await gm.evaluate(() =>
        [...document.querySelectorAll<HTMLButtonElement>('button[data-button="submit"]')]
          .filter(b => b.offsetParent)
          .at(-1)!
          .click()
      );
      const result = await gm.evaluate(async () => {
        const g = globalThis as any;
        const ok = await g.__smokeFlow;
        await new Promise(r => setTimeout(r, 2_000));
        return { ok, plays: g.__smokePlays };
      });
      expect(result.ok).toBe(true);
      expect(result.plays).toBeGreaterThan(0);
    });
  });
