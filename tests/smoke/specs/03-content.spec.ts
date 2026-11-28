import { expect, test } from "../fixtures";

// Runs before the mech and combat specs, which build from the imported core data.
test("the Compendium Manager imports the bundled Lancer Core Book data", async ({ gm, log }) => {
  test.setTimeout(240_000);
  await gm.evaluate(() => {
    const sidebar = (globalThis as any).ui.sidebar;
    sidebar.expand?.();
    sidebar.changeTab("compendium", "primary");
  });
  await gm.locator("#lcp-manager-button").click();
  const manager = gm.locator("#lcp-manager");
  await expect(manager).toBeVisible();

  // Every official pack starts selected: clear the selection, then pick only the core book
  const rows = manager.locator(".lcp-table__rows .row:not(.header)", { hasText: "Lancer Core Book Data" });
  await expect(rows.first()).toBeVisible();
  const selectAll = manager.locator(".lcp-table__rows .row.header input.content-checkbox").first();
  if (await selectAll.isChecked()) await selectAll.click();
  await rows.first().click();
  await manager.locator("button.lcp-bulk-import").click();

  // Import is done once the frame compendium holds the core frames
  await expect
    .poll(
      () =>
        gm.evaluate(async () => {
          const frame = await (globalThis as any).game.lancer.fromLid("mf_standard_pattern_i_everest");
          return frame?.name ?? null;
        }),
      { timeout: 200_000, intervals: [2_000] }
    )
    .toMatch(/everest/i);
});
