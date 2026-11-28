import { test as base, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

/** Console messages collected while a test runs. */
export interface ConsoleLog {
  errors: string[];
  warnings: string[];
  deprecations: string[];
}

// Messages that are noise rather than Lancer problems
const IGNORED = [
  // Reported with its URL by the response listener instead
  /^Failed to load resource/,
  /favicon/i,
  /Failed to load resource.*\/(icons|ui)\//i,
  /AudioContext was not allowed to start/i,
  /WebGL/i,
];

const DEPRECATION = /deprecat|will be removed/i;

/** Join the running smoke world as its Gamemaster and wait until the game is ready. */
async function joinAsGM(page: Page) {
  await page.goto("/join");
  await page.selectOption('select[name="userId"]', { label: "Gamemaster" });
  await Promise.all([page.waitForURL(/\/game/), page.click('button[name="join"]')]);
  await page.waitForFunction(() => (globalThis as any).game?.ready === true, null, { timeout: 60_000 });
  // A world's first GM login starts Foundry's welcome tour, whose overlay does not go away through
  // the Tour API. Foundry records that it was shown, so reloading once gives a clean session.
  await page.waitForTimeout(3_000);
  await page.reload();
  await page.waitForFunction(() => (globalThis as any).game?.ready === true, null, { timeout: 60_000 });
  // First launch opens Foundry's welcome tour and Lancer's Compendium Manager (with its own tour)
  // a few seconds after ready. Keep dismissing them until nothing new appears for a while.
  const dismissed = await page.evaluate(async () => {
    const g = globalThis as any;
    const seen: string[] = [];
    const dismiss = async () => {
      let closed = 0;
      const Tour = g.foundry.nue?.Tour;
      const tour = Tour?.tourInProgress ?? Tour?.activeTour;
      if (tour && !seen.includes(`tour:${tour.id}`)) {
        seen.push(`tour:${tour.id}`);
        await tour.exit?.();
        closed++;
      }
      // instances is a Map of every AppV2 application, including the sidebar and HUD
      for (const app of Array.from(g.foundry.applications.instances?.values() ?? []) as any[]) {
        if (app.hasFrame && app.rendered && !app.minimized) {
          seen.push(`${app.constructor.name}#${app.id}`);
          await app.close?.();
          closed++;
        }
      }
      for (const w of Object.values(g.ui.windows ?? {}) as any[]) {
        if (!w.rendered) continue;
        seen.push(`${w.constructor.name}#${w.id}`);
        await w.close?.();
        closed++;
      }
      return closed;
    };
    // Give up after 30s so a window that refuses to close fails a test instead of hanging setup
    const deadline = Date.now() + 30_000;
    let quietFor = 0;
    while (quietFor < 4_000 && Date.now() < deadline) {
      const closed = await dismiss();
      quietFor = closed ? 0 : quietFor + 500;
      await new Promise(r => setTimeout(r, 500));
    }
    return seen;
  });
  if (dismissed.length) console.log(`Dismissed on login: ${dismissed.join(", ")}`);
}

/**
 * A logged-in GM page shared by all tests in a file, plus the console messages seen during each
 * test. Each test fails on console errors unless it calls `log.allow(pattern)` first.
 */
export const test = base.extend<{ log: ConsoleLog & { allow(pattern: RegExp): void } }, { gm: Page }>({
  gm: [
    async ({ browser }, use) => {
      const page = await browser.newPage();
      await joinAsGM(page);
      await use(page);
      await page.close();
    },
    { scope: "worker" },
  ],
  log: async ({ gm }, use, testInfo) => {
    const log: ConsoleLog = { errors: [], warnings: [], deprecations: [] };
    const allowed: RegExp[] = [];
    const onConsole = (m: { type(): string; text(): string }) => {
      const text = m.text();
      if (IGNORED.some(r => r.test(text))) return;
      if (DEPRECATION.test(text)) log.deprecations.push(text.split("\n")[0]);
      else if (m.type() === "error") log.errors.push(text);
      else if (m.type() === "warning") log.warnings.push(text);
    };
    const onPageError = (e: Error) =>
      log.errors.push(`Uncaught: ${e.message}\n${(e.stack ?? "").split("\n").slice(1, 6).join("\n")}`);
    // The console only says "Failed to load resource"; record which URL failed instead
    const onResponse = (r: { status(): number; url(): string }) => {
      if (r.status() >= 400) log.errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`);
    };
    gm.on("console", onConsole);
    gm.on("pageerror", onPageError);
    gm.on("response", onResponse);
    await use({ ...log, allow: (r: RegExp) => allowed.push(r) });
    gm.off("console", onConsole);
    gm.off("pageerror", onPageError);
    gm.off("response", onResponse);

    // Keep a running list of deprecations across the whole run
    if (log.deprecations.length) {
      const file = path.join(__dirname, "results", "deprecations.txt");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, log.deprecations.map(d => `[${testInfo.title}] ${d}`).join("\n") + "\n");
    }
    const errors = log.errors.filter(e => !allowed.some(r => r.test(e)));
    if (errors.length) await testInfo.attach("console-errors", { body: errors.join("\n\n") });
    expect(errors, "console errors during the test").toEqual([]);
  },
});

export { expect };
