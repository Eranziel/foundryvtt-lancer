import { expect, test } from "../fixtures";

const ENABLED = (process.env.SMOKE_ENABLED_MODULES ?? "").split(",").filter(Boolean);

test.describe("enabled modules", () => {
  test.skip(!ENABLED.length, "no modules enabled for this run");

  for (const id of ENABLED) {
    test(`${id} is active`, async ({ gm, log }) => {
      const mod = await gm.evaluate(id => {
        const m = (globalThis as any).game.modules.get(id);
        return m ? { active: m.active, version: m.version, availability: m.availability } : null;
      }, id);
      expect(mod, `${id} is installed`).not.toBeNull();
      expect(mod!.active).toBe(true);
    });
  }
});
