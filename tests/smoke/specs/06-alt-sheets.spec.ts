import { expect, test } from "../fixtures";

const MODULE = "lancer-alternative-sheets";
const ENABLED = (process.env.SMOKE_ENABLED_MODULES ?? "").split(",").includes(MODULE);

const SHEETS: Record<string, string> = {
  pilot: "LAPilotSheet",
  mech: "LAMechSheet",
  npc: "LANPCSheet",
  deployable: "LADeployableSheet",
};

test.describe("Lancer Alternative Sheets", () => {
  test.skip(!ENABLED, `${MODULE} is not enabled for this run`);

  for (const [type, sheetClass] of Object.entries(SHEETS)) {
    test(`${type} opens in ${sheetClass} and every tab renders`, async ({ gm, log }) => {
      // Licensed items look up their license in the content compendiums
      log.allow(/^License pack not found$/);
      const opened = await gm.evaluate(
        async ({ type, sheetClass, module }) => {
          const g = globalThis as any;
          // Prefer the actors the earlier specs built from core data (a framed mech, a linked pilot)
          const existing = g.game.actors.find((a: any) => a.type === type && a.name.startsWith("Smoke"));
          const actor = existing ?? (await g.getDocumentClass("Actor").create({ name: `Smoke Alt ${type}`, type }));
          await actor.setFlag("core", "sheetClass", `${module}.${sheetClass}`);
          // Changing the sheet class replaces the cached sheet instance
          const sheet = actor.sheet;
          try {
            await sheet._render(true);
          } catch (e: any) {
            return { id: actor.id, error: String(e?.stack ?? e), sheet: sheet.constructor.name };
          }
          return { id: actor.id, error: null, sheet: sheet.constructor.name, appId: sheet.id };
        },
        { type, sheetClass, module: MODULE }
      );
      expect(opened.error).toBeNull();
      expect(opened.sheet).toBe(sheetClass);

      // Click through every tab the sheet offers, at every level
      const sheetEl = gm.locator(`#${opened.appId}`);
      await expect(sheetEl).toBeVisible();
      const tabs = sheetEl.locator(".la-tab[data-tab]");
      const count = await tabs.count();
      for (let i = 0; i < count; i++) {
        const tab = tabs.nth(i);
        if (await tab.isVisible()) await tab.click();
      }
      await gm.waitForTimeout(500);

      await gm.evaluate(async id => {
        const actor = (globalThis as any).game.actors.get(id);
        await actor.sheet.close();
        await actor.unsetFlag("core", "sheetClass");
      }, opened.id);
    });
  }
});
