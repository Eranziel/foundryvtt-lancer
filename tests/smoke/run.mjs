#!/usr/bin/env node
// Lancer smoke run: build the system, start a throwaway local Foundry in Docker, recreate the test
// world, run the Playwright suite against it, then stop Foundry.
//
//   npm run smoke                     run everything against the default Foundry version
//   npm run smoke -- --keep           leave Foundry running afterwards (http://127.0.0.1:30100)
//   npm run smoke -- --no-build       skip `npm run build`
//   SMOKE_FOUNDRY_VERSION=14.369 npm run smoke   test another Foundry build
//   npm run smoke -- -g "sheets"      extra arguments go to `playwright test`
//
// Needs tests/smoke/.env with FOUNDRY_USERNAME and FOUNDRY_PASSWORD. On the very first run Foundry
// asks for its license agreement to be accepted: open the printed URL, accept it, and run again.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const PORT = process.env.SMOKE_PORT ?? "30100";
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = path.join(HERE, "data");

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const build = !args.includes("--no-build");
const playwrightArgs = args.filter(a => a !== "--keep" && a !== "--no-build");

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", cwd: ROOT, ...opts });
  if (r.status !== 0 && !opts.allowFail) {
    console.error(`\n${cmd} ${cmdArgs.join(" ")} failed (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
  return r.status;
}

const compose = (...a) => run("docker", ["compose", "-f", path.join(HERE, "compose.yaml"), ...a], { cwd: HERE });

async function waitForServer(timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(BASE + "/", { redirect: "manual" });
      return res.headers.get("location") ?? "/";
    } catch {
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  throw new Error(`Foundry did not answer on ${BASE} within ${timeoutMs / 1000}s`);
}

if (!fs.existsSync(path.join(HERE, ".env"))) {
  console.error("tests/smoke/.env is missing. Create it with FOUNDRY_USERNAME=... and FOUNDRY_PASSWORD=...");
  process.exit(1);
}

if (build) run("npm", ["run", "build"]);

// Docker creates missing mount points as root, which Foundry (uid 1000) then cannot write into
for (const dir of ["Data/systems/lancer", "Data/worlds", "Data/modules"]) {
  fs.mkdirSync(path.join(DATA, dir), { recursive: true });
}

// Start from a clean world every run
compose("down", "--remove-orphans");
fs.rmSync(path.join(DATA, "Data/worlds/lancer-smoke"), { recursive: true, force: true });
compose("up", "-d");

let status = 1;
try {
  const location = await waitForServer();
  if (location.includes("/license")) {
    console.error(
      `\nFoundry's license agreement has not been accepted yet. Open ${BASE}/license, accept it, then run again.`
    );
    keep || compose("down");
    process.exit(2);
  }
  status = run("npx", ["playwright", "test", "-c", path.join(HERE, "playwright.config.ts"), ...playwrightArgs], {
    allowFail: true,
    env: { ...process.env, SMOKE_BASE_URL: BASE },
  });
} finally {
  if (keep)
    console.log(
      `\nFoundry is still running at ${BASE} (stop it with: docker compose -f tests/smoke/compose.yaml down)`
    );
  else compose("down");
}
process.exit(status);
