import { expect, test } from "../fixtures";

test("the world loads with the Lancer system on Foundry v14", async ({ gm, log }) => {
  const info = await gm.evaluate(() => {
    const g = (globalThis as any).game;
    return {
      system: g.system.id,
      version: g.system.version,
      generation: g.release.generation,
      isGM: g.user.isGM,
      lancerApi: Object.keys(g.lancer ?? {}),
    };
  });
  expect(info.system).toBe("lancer");
  expect(info.generation).toBe(14);
  expect(info.isGM).toBe(true);
  expect(info.lancerApi).toEqual(expect.arrayContaining(["flows", "entities", "canvas", "importActor"]));
});

test("the LANCER Help button is in the settings sidebar and opens", async ({ gm, log }) => {
  await gm.evaluate(() => {
    const sidebar = (globalThis as any).ui.sidebar;
    sidebar.expand?.();
    sidebar.changeTab("settings", "primary");
  });
  const help = gm.locator("#triggler-form");
  await expect(help).toBeVisible();
  await help.click();
  await expect(
    gm
      .locator(".application, .app")
      .filter({ hasText: /LANCER/i })
      .first()
  ).toBeVisible();
});
