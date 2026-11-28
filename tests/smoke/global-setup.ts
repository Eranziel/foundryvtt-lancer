import { chromium, type FullConfig } from "@playwright/test";

export const WORLD_ID = "lancer-smoke";
// Local test-only admin key, set in compose.yaml
const ADMIN_KEY = "lancer-smoke-admin";

/** Log in as server admin, create the smoke world with the Lancer system and launch it. */
export default async function globalSetup(config: FullConfig) {
  const { baseURL, launchOptions } = config.projects[0].use;
  const browser = await chromium.launch(launchOptions);
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  try {
    await page.goto(`${baseURL}/auth`);
    await page.fill('input[name="adminPassword"]', ADMIN_KEY);
    await Promise.all([page.waitForURL(/\/setup/), page.press('input[name="adminPassword"]', "Enter")]);
    await page.waitForFunction(() => (globalThis as any).game?.view === "setup" && !!(globalThis as any).game?.systems);

    const result = await page.evaluate(async worldId => {
      const g = (globalThis as any).game;
      const system = g.systems.get("lancer");
      if (!system) return { error: "The lancer system is not installed (is dist/ built and mounted?)" };
      if (!g.worlds.has(worldId)) {
        // Foundry v14 creates worlds through the /create route, not /setup
        const res = await fetch((globalThis as any).foundry.utils.getRoute("create"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "createWorld", id: worldId, title: "Lancer Smoke", system: "lancer" }),
        });
        if (!res.ok) return { error: `createWorld failed: ${res.status} ${await res.text()}` };
      }
      await g.post({ action: "launchWorld", world: worldId }, { notify: false });
      return { system: `${system.id}@${system.version}`, availability: system.availability };
    }, WORLD_ID);
    if ("error" in result) throw new Error(result.error);
    console.log(`Smoke world launched with ${result.system} (availability ${result.availability})`);

    // Enable the requested modules. They load on the next page load, which the tests' own login does.
    const modules = (process.env.SMOKE_ENABLED_MODULES ?? "").split(",").filter(Boolean);
    if (modules.length) {
      await page.goto(`${baseURL}/join`);
      await page.selectOption('select[name="userId"]', { label: "Gamemaster" });
      await Promise.all([page.waitForURL(/\/game/), page.click('button[name="join"]')]);
      await page.waitForFunction(() => (globalThis as any).game?.ready === true, null, { timeout: 60_000 });
      const status = await page.evaluate(async ids => {
        const g = (globalThis as any).game;
        const config = { ...g.settings.get("core", "moduleConfiguration") };
        const missing = ids.filter((id: string) => !g.modules.has(id));
        for (const id of ids) if (g.modules.has(id)) config[id] = true;
        await g.settings.set("core", "moduleConfiguration", config);
        return {
          missing,
          versions: ids
            .filter((id: string) => g.modules.has(id))
            .map((id: string) => `${id}@${g.modules.get(id).version}`),
        };
      }, modules);
      if (status.missing.length) throw new Error(`Modules not installed: ${status.missing.join(", ")}`);
      console.log(`Enabled modules: ${status.versions.join(", ")}`);
    }
  } finally {
    await browser.close();
  }
}
