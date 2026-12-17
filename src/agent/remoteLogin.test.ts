import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deviceCodeFromOutput, loginUrlFromOutput } from "./providers/codex.js";
import { printedLoginUrl } from "./providers/claude.js";

// What the CLIs print with no browser, as seen on Linux (#909).
const CODEX_DEVICE = [
  "Follow these steps to sign in with ChatGPT using device code authorization:",
  "",
  "1. Open this link in your browser and sign in to your account",
  "   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m",
  "",
  "2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m",
  "   \x1b[94mAB12-CD34E\x1b[0m",
  "",
].join("\n");

test("codex --device-auth: the page and the one-time code", () => {
  assert.equal(loginUrlFromOutput(CODEX_DEVICE), "https://auth.openai.com/codex/device");
  assert.equal(deviceCodeFromOutput(CODEX_DEVICE), "AB12-CD34E");
  // The code comes after the page: until it is printed there is none.
  assert.equal(deviceCodeFromOutput(CODEX_DEVICE.slice(0, CODEX_DEVICE.indexOf("2. Enter"))), null);
  assert.equal(deviceCodeFromOutput(CODEX_DEVICE.slice(0, CODEX_DEVICE.indexOf("AB12"))), null);
});

test("claude auth login: the printed URL once its line has ended", () => {
  const url = "https://claude.com/cai/oauth/authorize?code=true&client_id=x&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s";
  const out = `Opening browser to sign in…\nIf the browser didn't open, visit: ${url}\nPaste code here if prompted > `;
  assert.equal(printedLoginUrl(out), url);
  assert.equal(printedLoginUrl(out.slice(0, out.indexOf("&state"))), null);
  assert.equal(printedLoginUrl("Opening browser to sign in…\n"), null);
});

test("a login is from away for a paired device, the web listener, or a daemon with no desktop session (#1069, #1101)", async () => {
  const { loginFromAway } = await import("./routes.js");
  assert.equal(loginFromAway({}, () => true), false);
  assert.equal(loginFromAway({ device: "d1" }, () => true), true);
  assert.equal(loginFromAway({ web: true }, () => true), true);
  assert.equal(loginFromAway({}, () => false), true);
});

test("a Linux daemon started before the desktop finds its Wayland or X socket (#1101)", async () => {
  const { displayEnv } = await import("../display.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-display-"));
  const runtime = path.join(root, "run");
  const x11 = path.join(root, "x11");
  fs.mkdirSync(runtime);
  fs.mkdirSync(x11);
  // Plain files stand in for the sockets: the stat says which are sockets and who owns them.
  const owners = new Map<string, number>();
  const stat = (file: string) => ({ isSocket: () => owners.has(file), uid: owners.get(file) ?? 0 });
  const socket = (file: string, uid: number) => {
    fs.writeFileSync(file, "");
    owners.set(file, uid);
  };
  try {
    assert.deepEqual(displayEnv({}, "win32"), {});
    assert.deepEqual(displayEnv({ DISPLAY: ":0" }, "linux", { runtime, x11, uid: 1000, stat }), { DISPLAY: ":0" });
    assert.equal(displayEnv({}, "linux", { runtime, x11, uid: 1000, stat }), null);
    fs.writeFileSync(path.join(runtime, "wayland-1"), "not a socket");
    assert.equal(displayEnv({}, "linux", { runtime, x11, uid: 1000, stat }), null);
    socket(path.join(x11, "X0"), 0);
    assert.deepEqual(displayEnv({}, "linux", { runtime, x11, uid: 1000, stat }), { DISPLAY: ":0" });
    socket(path.join(runtime, "wayland-0"), 1000);
    socket(path.join(x11, "X1"), 1000);
    // Next to Wayland only the user's own X socket (Xwayland) counts.
    assert.deepEqual(displayEnv({}, "linux", { runtime, x11, uid: 1000, stat }), { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":1" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
