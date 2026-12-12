// Linux side of npm run desktop:install: a per-user install with no root. The exe goes in
// ~/.local/share/scribe-desktop, with a menu entry, hicolor icons and a ~/.local/bin/scribe-desktop link.
// Launch at startup stays a setting in the app (desktop/src/startup.rs writes ~/.config/autostart/scribe.desktop).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ICONS = [
  ["32x32", "32x32.png"],
  ["128x128", "128x128.png"],
  ["256x256", "128x128@2x.png"],
  ["512x512", "icon.png"],
];
const ICON_NAME = "scribe";
const DESKTOP_FILE = "scribe.desktop";
const LINK = "scribe-desktop";

function xdg(name, fallback) {
  const dir = process.env[name];
  return dir && path.isAbsolute(dir) ? dir : path.join(os.homedir(), fallback);
}
const dataHome = () => xdg("XDG_DATA_HOME", path.join(".local", "share"));
const configHome = () => xdg("XDG_CONFIG_HOME", ".config");
const binDir = () => path.join(os.homedir(), ".local", "bin");
const menuEntry = () => path.join(dataHome(), "applications", DESKTOP_FILE);
const autostartEntry = () => path.join(configHome(), "autostart", DESKTOP_FILE);

export function defaultFolder() {
  return path.join(dataHome(), "scribe-desktop");
}

/** The daemon's data folder (src/config.ts) is not a place for the program. */
export function checkFolder(folder) {
  const data = [process.env.SCRIBE_HOME, path.join(dataHome(), "scribe"), path.join(os.homedir(), "scribe")].filter(Boolean);
  if (data.some((dir) => path.resolve(dir) === folder)) {
    console.error(`${folder} is Scribe's data folder; install the app somewhere else (default ${defaultFolder()}).`);
    process.exit(1);
  }
}

export function isInside(file, dir) {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Running copies of the app: [{ pid, exe }] from /proc, by executable name. */
export function runningApps(names) {
  const apps = [];
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let exe;
    try {
      exe = fs.readlinkSync(`/proc/${pid}/exe`);
    } catch {
      continue;
    }
    // A copy whose file was replaced since it started reads "<path> (deleted)".
    exe = exe.replace(/ \(deleted\)$/, "");
    if (names.includes(path.basename(exe))) apps.push({ pid: Number(pid), exe });
  }
  return apps;
}

export function signal(apps, sig) {
  for (const { pid } of apps) {
    try {
      process.kill(pid, sig);
    } catch {}
  }
}

// What the CEF runtime loads from beside the exe (it has RUNPATH $ORIGIN); the rest of the CEF folder is build input.
const CEF_FILES = [
  "libcef.so",
  "libvk_swiftshader.so",
  "libvulkan.so.1",
  "vk_swiftshader_icd.json",
  "chrome-sandbox",
  "chrome_100_percent.pak",
  "chrome_200_percent.pak",
  "resources.pak",
  "icudtl.dat",
  "v8_context_snapshot.bin",
  "locales",
];

/** The CEF distribution cef-dll-sys unpacked for the latest release build. */
function cefDistribution(targetDir) {
  const builds = path.join(targetDir, "release", "build", "cef-dll-sys");
  let newest;
  for (const hash of fs.existsSync(builds) ? fs.readdirSync(builds) : []) {
    const dir = path.join(builds, hash, "out", "cef_linux_x86_64");
    if (!fs.existsSync(path.join(dir, "libcef.so"))) continue;
    const built = fs.statSync(path.join(builds, hash)).mtimeMs;
    if (!newest || built > newest.built) newest = { dir, built };
  }
  if (!newest) throw new Error(`No CEF distribution under ${builds}; did the release build run?`);
  return newest.dir;
}

/**
 * Copies the CEF runtime beside the installed exe. Each file is staged and renamed into place, so a
 * running copy keeps the libcef.so it mapped; unchanged files (same size and time) are skipped.
 */
export function installCef(targetDir, folder) {
  const source = cefDistribution(targetDir);
  fs.mkdirSync(folder, { recursive: true });
  let copied = 0;
  const copy = (from, to) => {
    const stat = fs.statSync(from);
    if (stat.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name));
      return;
    }
    try {
      const old = fs.statSync(to);
      if (old.size === stat.size && Math.trunc(old.mtimeMs) === Math.trunc(stat.mtimeMs)) return;
    } catch {}
    const staged = `${to}.tmp`;
    // A reflink where the filesystem has them (btrfs): libcef.so alone is over a gigabyte.
    fs.copyFileSync(from, staged, fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(staged, stat.mode & 0o777);
    fs.utimesSync(staged, stat.atime, stat.mtime);
    fs.renameSync(staged, to);
    copied++;
  };
  for (const name of CEF_FILES) copy(path.join(source, name), path.join(folder, name));
  console.log(copied ? `CEF runtime: ${copied} files from ${source}` : "CEF runtime: up to date");
}

/** Menu entry, icons and a command-line link for the installed exe. */
export function integrate(root, installed) {
  const icons = path.join(dataHome(), "icons", "hicolor");
  for (const [size, file] of ICONS) {
    const dir = path.join(icons, size, "apps");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(root, "desktop", "icons", file), path.join(dir, `${ICON_NAME}.png`));
  }
  writeAtomic(menuEntry(), [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Scribe",
    "GenericName=Page hub",
    "Comment=A local hub of HTML pages that you and your agents share",
    `Exec=${execArg(installed)}`,
    `TryExec=${keyString(installed)}`,
    `Icon=${ICON_NAME}`,
    // Tauri's GTK window class is the binary name, so docks and Wayland compositors match it to this entry.
    "StartupWMClass=scribe",
    "Terminal=false",
    "Categories=Utility;",
    "",
  ].join("\n"));
  fs.mkdirSync(binDir(), { recursive: true });
  const link = path.join(binDir(), LINK);
  fs.rmSync(link, { force: true });
  fs.symlinkSync(installed, link);
  quiet("gtk-update-icon-cache", ["-q", "-t", "-f", icons]);
  quiet("update-desktop-database", ["-q", path.dirname(menuEntry())]);
  console.log(`Menu entry: ${menuEntry()}`);
  console.log(`Icons: ${icons}/*/apps/${ICON_NAME}.png`);
  console.log(`Command: ${link}`);
  if (!(process.env.PATH ?? "").split(path.delimiter).includes(binDir())) {
    console.log(`(${binDir()} is not on PATH; the menu entry works regardless.)`);
  }
}

/** Removes what install and the app's launch-at-startup setting added. Leaves the data folder alone. */
export function uninstall(folder = defaultFolder()) {
  folder = path.resolve(folder);
  checkFolder(folder);
  const exe = path.join(folder, "scribe");
  const running = runningApps(["scribe"]).filter((app) => app.exe === exe);
  if (running.length) {
    console.error(`Close the running app first (${exe}, pid ${running.map((app) => app.pid).join(", ")}).`);
    process.exit(1);
  }
  const link = path.join(binDir(), LINK);
  let linked = false;
  try {
    linked = fs.readlinkSync(link) === exe;
  } catch {}
  const icons = path.join(dataHome(), "icons", "hicolor");
  const files = [
    exe,
    menuEntry(),
    ...ICONS.map(([size]) => path.join(icons, size, "apps", `${ICON_NAME}.png`)),
    ...(linked ? [link] : []),
    ...(isOurAutostart(exe) ? [autostartEntry()] : []),
  ];
  files.push(...CEF_FILES.map((name) => path.join(folder, name)));
  for (const file of files) {
    if (fs.existsSync(file) || isSymlink(file)) {
      fs.rmSync(file, { recursive: true, force: true });
      console.log(`Removed ${file}`);
    }
  }
  try {
    fs.rmdirSync(folder);
  } catch {}
  quiet("gtk-update-icon-cache", ["-q", "-t", "-f", icons]);
  quiet("update-desktop-database", ["-q", path.dirname(menuEntry())]);
}

function isOurAutostart(exe) {
  try {
    return fs.readFileSync(autostartEntry(), "utf8").includes(keyString(exe));
  } catch {
    return false;
  }
}

function isSymlink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staged = `${file}.tmp`;
  fs.writeFileSync(staged, text);
  fs.renameSync(staged, file);
}

/** A key file string value: backslashes doubled (Desktop Entry spec). */
function keyString(value) {
  return value.replace(/\\/g, "\\\\");
}

/** One quoted Exec argument, the same quoting as desktop/src/startup.rs. */
function execArg(arg) {
  return keyString(`"${arg.replace(/["`$\\]/g, "\\$&").replace(/%/g, "%%")}"`);
}

function quiet(command, args) {
  spawnSync(command, args, { stdio: "ignore" });
}

/** A running copy's environment, so a restart from a shell without the session's (Keeper, ssh) still finds the display. */
export function appEnv(pid) {
  try {
    const pairs = fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean);
    return Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  } catch {
    return undefined;
  }
}
