// Builds the release desktop app and copies the exe into a folder, replacing a running copy.
// Usage: npm run desktop:install -- <target folder>
// Linux: the folder is optional (default ~/.local/share/scribe-desktop); it also adds a menu entry and icons.
// npm run desktop:install -- --uninstall removes them again (Linux).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installRelease } from "./install-release.mjs";
import { requireToolchain, tauriCli } from "./cargo-env.mjs";
import * as linux from "./install-linux.mjs";

const isWindows = process.platform === "win32";
const isLinux = process.platform === "linux";
const EXE = isWindows ? "scribe.exe" : "scribe";
const PREVIOUS_EXES = isWindows ? ["agent-board-desktop.exe", "board.exe"] : ["agent-board-desktop", "board"];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
if (isLinux && args.includes("--uninstall")) {
  linux.uninstall(args.find((arg) => arg !== "--uninstall"));
  process.exit(0);
}
const target = args[0] ?? (isLinux ? linux.defaultFolder() : undefined);
if (!target) {
  console.error("Usage: npm run desktop:install -- <target folder>");
  process.exit(1);
}
if (isLinux) linux.checkFolder(path.resolve(target));
const installed = path.join(path.resolve(target), EXE);
// Linux: the environment of the copy being replaced, for its restart.
let sessionEnv;

const env = requireToolchain(root);
const tauriJs = tauriCli(root);

// Cargo may use CARGO_TARGET_DIR or a configured target-dir (including in worktrees).
const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--manifest-path", path.join(root, "desktop", "Cargo.toml"), "--format-version", "1", "--no-deps"], { cwd: root, env, encoding: "utf8" }));
const built = path.join(metadata.target_directory, "release", EXE);

console.log("Building the release app");
const build = spawnSync(process.execPath, [tauriJs, "build", "--no-bundle"], { cwd: root, stdio: "inherit", env });
if (build.status !== 0) {
  console.error("Release build failed");
  process.exit(build.status ?? 1);
}

// Before the exe: the new one needs its libcef.so in place when it is restarted.
if (isLinux) {
  try {
    linux.installCef(metadata.target_directory, path.dirname(installed));
  } catch (error) {
    console.error("Could not copy the CEF runtime:", error.message);
    process.exit(1);
  }
}

try {
  await installRelease({ built, installed, runningApps, stop: stopApp, restart: restartApp });
} catch (error) {
  console.error("Desktop installation failed:", error);
  process.exit(1);
}
for (const name of PREVIOUS_EXES) {
  const leftover = path.join(path.dirname(installed), name);
  if (fs.existsSync(leftover)) {
    try {
      fs.unlinkSync(leftover);
    } catch (error) {
      console.warn(`Could not remove ${leftover}: ${error.message}`);
    }
  }
}
console.log(`Copied to ${installed}`);
if (isLinux) linux.integrate(root, installed);

function processNames() {
  return [EXE, ...PREVIOUS_EXES];
}

// The cargo target folder holds `npm run desktop` debug copies: leave those running (Linux).
function ownApps() {
  return linux.runningApps(processNames()).filter((app) => !linux.isInside(app.exe, metadata.target_directory));
}

function isImageRunning(name) {
  const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/NH"], { encoding: "utf8" });
  return out.toLowerCase().includes(name.toLowerCase());
}

function isRunning() {
  if (isLinux) return ownApps().length > 0;
  return processNames().some(isImageRunning);
}

// Capture the actual paths, including an older executable name or another install folder.
function runningApps() {
  if (isLinux) {
    const apps = ownApps();
    sessionEnv ??= apps.length ? linux.appEnv(apps[0].pid) : undefined;
    return [...new Set(apps.map((app) => app.exe))];
  }
  const names = processNames().map((name) => `'${path.parse(name).name}'`).join(",");
  const script = `$ErrorActionPreference = 'Stop'; $apps = @(Get-Process -Name ${names} -ErrorAction SilentlyContinue); $paths = @($apps | ForEach-Object { if (!$_.Path) { throw 'Cannot read the running desktop executable path' }; $_.Path } | Select-Object -Unique); ConvertTo-Json -InputObject $paths -Compress`;
  return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true }));
}

// Launching also points agents at this copy (it rewrites desktop.json on start).
async function restartApp(executable, recovering) {
  if (recovering && runningApps().some((app) => isWindows ? app.toLowerCase() === executable.toLowerCase() : app === executable)) return;
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [], { detached: true, stdio: "ignore", env: sessionEnv ?? process.env });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
  console.log(recovering ? `Restarted the previous desktop app: ${executable}` : "Restarted the desktop app");
}

/** Ask the window to close first so it saves its layout; force it only if that does not work. */
function stopApp() {
  console.log("Closing the desktop app");
  if (isLinux) {
    linux.signal(ownApps(), "SIGTERM");
    if (waitForExit(5000)) return;
    linux.signal(ownApps(), "SIGKILL");
    if (!waitForExit(5000)) throw new Error("The desktop app is still running; close it and try again");
    return;
  }
  for (const name of processNames().filter(isImageRunning)) {
    spawnSync("taskkill", ["/IM", name], { stdio: "ignore" });
  }
  if (waitForExit(5000)) {
    return;
  }
  for (const name of processNames().filter(isImageRunning)) {
    spawnSync("taskkill", ["/IM", name, "/F"], { stdio: "ignore" });
  }
  if (!waitForExit(5000)) {
    throw new Error("The desktop app is still running; close it and try again");
  }
}

function waitForExit(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!isRunning()) {
      return true;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
  return !isRunning();
}
