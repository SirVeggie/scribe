import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Dirs = { runtime?: string; x11?: string; uid?: number; stat?: (file: string) => { isSocket(): boolean; uid: number } };

function sockets(dir: string, pattern: RegExp, uid: number | undefined, stat: NonNullable<Dirs["stat"]>): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => pattern.test(name))
      .filter((name) => {
        const info = stat(path.join(dir, name));
        return info.isSocket() && (uid === undefined || info.uid === uid);
      })
      .sort();
  } catch {
    return [];
  }
}

/**
 * The user's graphical session on Linux, as the env vars a browser or xdg-open needs (#1101). The
 * systemd user unit starts the daemon at boot, before any desktop, so its own env has neither DISPLAY nor
 * WAYLAND_DISPLAY even while the user sits at one: look for the compositor's socket in the runtime dir
 * and an X server socket instead. Null on a headless box. Other platforms always have a desktop: {}.
 */
export function displayEnv(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, dirs: Dirs = {}): Record<string, string> | null {
  if (platform !== "linux") return {};
  if (env.DISPLAY || env.WAYLAND_DISPLAY) {
    const out: Record<string, string> = {};
    if (env.DISPLAY) out.DISPLAY = env.DISPLAY;
    if (env.WAYLAND_DISPLAY) out.WAYLAND_DISPLAY = env.WAYLAND_DISPLAY;
    return out;
  }
  const uid = dirs.uid ?? os.userInfo().uid;
  const runtime = dirs.runtime ?? env.XDG_RUNTIME_DIR ?? `/run/user/${uid}`;
  const x11 = dirs.x11 ?? "/tmp/.X11-unix";
  const stat = dirs.stat ?? fs.statSync;
  const out: Record<string, string> = {};
  const wayland = sockets(runtime, /^wayland-\d+$/, undefined, stat)[0];
  if (wayland) out.WAYLAND_DISPLAY = wayland;
  // Xwayland's socket is the user's own; a plain Xorg server's belongs to root.
  const x = sockets(x11, /^X\d+$/, wayland ? uid : undefined, stat)[0];
  if (x) out.DISPLAY = `:${x.slice(1)}`;
  return Object.keys(out).length ? out : null;
}

/** Whether a browser can open on this machine: false on a headless Linux daemon. */
export function hasDisplay(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, dirs: Dirs = {}): boolean {
  return displayEnv(env, platform, dirs) !== null;
}

/** process.env with the desktop session's display vars added, for a child that may open a browser. */
export function withDisplay(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, ...displayEnv(env) };
}
