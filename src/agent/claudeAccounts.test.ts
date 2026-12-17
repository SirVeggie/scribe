import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { accountScore, combineLimits, pickAccount, planLabel, planWeight, prepareProfile, readAccountProfile, removeProfile, type PickCandidate } from "./claudeAccounts.js";
import { ClaudeAccountPool, mergeClaudeLimits, type AccountProvider } from "./claudeAccountPool.js";
import type { PlanLimits } from "./types.js";

const H = 3_600_000;
const now = 1_000 * H;
const limits = (five: number, week: number, weekResetH = 96, fiveResetH = 3): PlanLimits => ({
  at: now, source: "claude", availability: "available",
  windows: [
    { id: "five_hour", label: "5-hour", utilization: five, resetsAt: now + fiveResetH * H },
    { id: "seven_day", label: "Weekly", utilization: week, resetsAt: now + weekResetH * H },
  ],
});
const cand = (id: string, l?: PlanLimits, extra: Partial<PickCandidate> = {}): PickCandidate => ({ id, weight: 1, running: 0, ...(l ? { limits: l } : {}), ...extra });

test("the account whose weekly headroom expires soonest gets the next chat", () => {
  // 40% left over 20 h beats 70% left over 96 h.
  assert.equal(pickAccount([cand("a", limits(0.3, 0.6, 20)), cand("b", limits(0.1, 0.3, 96))], now), "a");
});

test("accounts at or near a full window are skipped while another has room", () => {
  assert.equal(pickAccount([cand("a", limits(0.97, 0.2, 10)), cand("b", limits(0.1, 0.3, 96))], now), "b");
  assert.equal(pickAccount([cand("a", limits(0.2, 0.96, 10)), cand("b", limits(0.1, 0.3, 96))], now), "b");
  assert.equal(accountScore(cand("a", limits(0.95, 0)), now), null);
});

test("running chats count against a nearly used 5-hour window, but not a roomy one", () => {
  const roomy = accountScore(cand("a", limits(0.1, 0.5), { running: 2 }), now)!;
  const idle = accountScore(cand("a", limits(0.1, 0.5)), now)!;
  assert.equal(roomy, idle);
  // 20% of the 5-hour window left and two chats running: it should lose to an account with room.
  const busy = cand("a", limits(0.8, 0.5, 48), { running: 2 });
  const other = cand("b", limits(0.1, 0.5, 120));
  assert.equal(pickAccount([busy, other], now), "b");
  assert.equal(pickAccount([{ ...busy, running: 0 }, other], now), "a");
});

test("equal accounts take turns: fewest running chats, then the one picked longest ago", () => {
  const l = limits(0.1, 0.3);
  assert.equal(pickAccount([cand("a", l, { running: 1 }), cand("b", l)], now), "b");
  assert.equal(pickAccount([cand("a", l, { lastPickedAt: now - 10 }), cand("b", l, { lastPickedAt: now - 100 })], now), "b");
});

test("a Max account's larger allowance counts in its favour", () => {
  assert.equal(pickAccount([cand("pro", limits(0.1, 0.5, 48)), cand("max", limits(0.1, 0.5, 48), { weight: 5 })], now), "max");
});

test("with every account full, the one that frees up soonest", () => {
  assert.equal(pickAccount([cand("a", limits(1, 0.5, 96, 4)), cand("b", limits(1, 0.5, 96, 1))], now), "b");
  // Both windows full on a: it waits for the later of the two.
  assert.equal(pickAccount([cand("a", limits(1, 1, 50, 1)), cand("b", limits(1, 0.2, 96, 3))], now), "b");
});

test("passed resets count as empty windows", () => {
  const l = limits(1, 0.5, 96, -1);
  assert.notEqual(accountScore(cand("a", l), now), null);
});

test("plan weights and labels", () => {
  assert.equal(planWeight({ plan: "claude_pro" }), 1);
  assert.equal(planWeight({ plan: "claude_max", tier: "default_claude_max_5x" }), 5);
  assert.equal(planWeight({ plan: "claude_max", tier: "default_claude_max_20x" }), 20);
  assert.equal(planLabel({ plan: "claude_max", tier: "default_claude_max_20x" }), "Max 20x");
  assert.equal(planLabel({ plan: "claude_pro", tier: "default_claude_ai" }), "Pro");
});

test("the combined meter averages by plan size and resets with the soonest account", () => {
  const out = combineLimits([
    { id: "default", email: "a@x", weight: 1, limits: limits(0.2, 0.6, 20, 2) },
    { id: "acc_1", email: "b@x", weight: 5, limits: limits(0.8, 0.0, 96, 4) },
    { id: "acc_2", weight: 1 },
  ], now)!;
  const five = out.windows.find((w) => w.id === "five_hour")!;
  const week = out.windows.find((w) => w.id === "seven_day")!;
  // The 5-hour window also by weekly headroom: 1 × 0.4 for a, 5 × 1.0 for b.
  assert.ok(Math.abs(five.utilization - (0.2 * 0.4 + 0.8 * 5) / 5.4) < 1e-9);
  assert.ok(Math.abs(week.utilization - 0.6 / 6) < 1e-9);
  assert.equal(five.resetsAt, now + 2 * H);
  assert.equal(out.accounts?.length, 3);
  assert.equal(out.accounts?.[1].email, "b@x");
  assert.equal(combineLimits([{ id: "x", weight: 1 }], now), null);
});

test("an account with its week nearly used up barely counts in the combined 5-hour window", () => {
  const out = combineLimits([
    { id: "default", weight: 1, limits: limits(0, 0.99, 20, 2) },
    { id: "acc_1", weight: 1, limits: limits(0.7, 0.08, 96, 4) },
  ], now)!;
  const five = out.windows.find((w) => w.id === "five_hour")!;
  assert.ok(five.utilization > 0.69, `5-hour ${five.utilization}`);
  const spent = combineLimits([
    { id: "default", weight: 1, limits: limits(0.2, 1, 20, 2) },
    { id: "acc_1", weight: 1, limits: limits(0.6, 1, 96, 4) },
  ], now)!;
  assert.ok(Math.abs(spent.windows.find((w) => w.id === "five_hour")!.utilization - 0.4) < 1e-9, "every week spent: plan weights");
});

test("merging keeps newer windows and drops older readings", () => {
  const first = limits(0.2, 0.4);
  const later = { ...limits(0.3, 0.4), at: now + 1000, windows: [{ id: "five_hour", label: "5-hour", utilization: 0.3 }] };
  const merged = mergeClaudeLimits(first, later)!;
  assert.equal(merged.limits.windows.find((w) => w.id === "five_hour")!.utilization, 0.3);
  assert.equal(merged.limits.windows.find((w) => w.id === "seven_day")!.utilization, 0.4);
  assert.equal(mergeClaudeLimits(merged.limits, first), null);
  assert.equal(mergeClaudeLimits(first, { ...later, availability: "unavailable" }), null);
});

test("an added account's folder links the shared folders and copies settings; removing it leaves them", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-accounts-"));
  try {
    const base = path.join(root, "base");
    fs.mkdirSync(path.join(base, "skills", "one"), { recursive: true });
    fs.writeFileSync(path.join(base, "skills", "one", "SKILL.md"), "skill");
    fs.writeFileSync(path.join(base, "settings.json"), "{}");
    const dir = path.join(root, "acc");
    prepareProfile(dir, base);
    assert.ok(fs.existsSync(path.join(base, "projects")), "projects is made so resume works across accounts");
    assert.equal(fs.readFileSync(path.join(dir, "skills", "one", "SKILL.md"), "utf8"), "skill");
    assert.equal(fs.readFileSync(path.join(dir, "settings.json"), "utf8"), "{}");
    fs.writeFileSync(path.join(dir, "projects", "t.jsonl"), "x");
    assert.ok(fs.existsSync(path.join(base, "projects", "t.jsonl")));
    fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "b@x", organizationType: "claude_pro", accessToken: "nope" } }));
    assert.deepEqual(readAccountProfile(dir), { email: "b@x", plan: "claude_pro" });
    removeProfile(dir);
    assert.ok(!fs.existsSync(dir));
    assert.equal(fs.readFileSync(path.join(base, "skills", "one", "SKILL.md"), "utf8"), "skill");
    assert.ok(fs.existsSync(path.join(base, "projects", "t.jsonl")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an account folder whose links lead nowhere (copied from another machine) is linked to the default folder again", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-acc-relink-"));
  try {
    const base = path.join(root, "base");
    fs.mkdirSync(path.join(base, "projects"), { recursive: true });
    const dir = path.join(root, "acc");
    fs.mkdirSync(dir);
    fs.symlinkSync(path.join(root, "Users", "x", ".claude", "projects"), path.join(dir, "projects"), "junction");
    fs.mkdirSync(path.join(dir, "file-history"));
    fs.writeFileSync(path.join(dir, "file-history", "own"), "kept");
    prepareProfile(dir, base);
    fs.writeFileSync(path.join(dir, "projects", "t.jsonl"), "x");
    assert.ok(fs.existsSync(path.join(base, "projects", "t.jsonl")), "transcripts land in the default folder");
    assert.equal(fs.readFileSync(path.join(dir, "file-history", "own"), "utf8"), "kept", "a real folder is left alone");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function pool(settings: Record<string, unknown> = {}, running: Record<string, number> = {}) {
  const provider: AccountProvider = {
    loginAccount: async () => false, accountStatus: async () => null, logoutAccount: async () => undefined,
    fetchPlanUsage: async () => null, signedIn: () => true,
  };
  return new ClaudeAccountPool({
    getSetting: <T,>(key: string, fallback: T) => (key in settings ? settings[key] as T : fallback),
    setSetting: (key, value) => { settings[key] = value; },
    provider: () => provider, dataDir: os.tmpdir(), defaultLimits: () => undefined,
    running: (id) => running[id] ?? 0, changed: () => undefined, offline: true,
  });
}

test("with one account the pool stays out of the way", () => {
  const p = pool();
  assert.equal(p.multi(), false);
  assert.equal(p.resolve({}, null), undefined);
  assert.equal(p.combined(), null);
  assert.deepEqual(p.env(undefined), {});
});

test("an account folder saved on another machine is derived again under this data folder", () => {
  const foreign = String.raw`C:\Users\me\AppData\Local\scribe\agent\claude-accounts\acc_1`;
  const settings: Record<string, unknown> = {
    claudeAccounts: { accounts: [{ id: "acc_1", dir: foreign, email: "a@x", addedAt: 1 }, { id: "../x", dir: "/tmp/x", addedAt: 2 }], use: "acc_1", picked: {} },
  };
  const p = pool(settings);
  const dir = path.join(os.tmpdir(), "agent", "claude-accounts", "acc_1");
  assert.equal(p.dir("acc_1"), dir);
  assert.deepEqual(p.ids(), ["acc_1"], "an id that is no folder name is dropped");
  assert.equal(p.use, "acc_1");
  assert.deepEqual((settings.claudeAccounts as { accounts: Array<{ dir: string }> }).accounts.map((a) => a.dir), [dir], "saved back");
  if (process.platform !== "win32") assert.throws(() => prepareProfile(foreign), /not an absolute path/, "made nowhere: Linux reads it as a relative path");
});

test("chats keep their account while warm, move after an hour idle, and follow a pinned account", () => {
  const settings: Record<string, unknown> = {
    claudeAccounts: { accounts: [{ id: "acc_1", dir: path.join(os.tmpdir(), "nope-acc_1"), addedAt: 1 }], use: "distribute", picked: {} },
    claudeAccountLimits: { acc_1: { ...limits(0.1, 0.1, 10), at: Date.now() } },
  };
  const p = pool(settings, { default: 3 });
  assert.equal(p.multi(), true);
  const first = p.resolve({}, null);
  assert.equal(first, "acc_1");
  assert.equal(p.resolve({ claudeAccount: "default" }, Date.now() - 5 * 60_000), "default", "a warm chat stays");
  assert.equal(p.resolve({ claudeAccount: "default" }, Date.now() - 2 * H), "acc_1", "a cold chat goes to the pick");
  assert.equal(p.resolve({ claudeAccount: "acc_gone" }, null), "acc_1", "a logged-out account's chat moves");
  p.setUse("default");
  assert.equal(p.resolve({ claudeAccount: "acc_1" }, Date.now()), "default");
  assert.equal(p.alternative("default"), null, "no switching while pinned");
  p.setUse("distribute");
  assert.deepEqual(p.alternative("default"), { account: "acc_1", label: "another account" });
  assert.throws(() => p.setUse("acc_unknown"));
});

test("a chat leaves an account that hit its usage limit, even while warm and with a roomy last reading (#920)", () => {
  const settings: Record<string, unknown> = {
    claudeAccounts: { accounts: [{ id: "acc_1", dir: path.join(os.tmpdir(), "nope-acc_1"), addedAt: 1 }], use: "distribute", picked: {} },
    claudeAccountLimits: { acc_1: { ...limits(0.1, 0.1, 10), at: Date.now() } },
  };
  const p = pool(settings);
  assert.equal(p.resolve({ claudeAccount: "acc_1" }, Date.now() - 60_000), "acc_1");
  p.limited("acc_1", Date.now() + H);
  assert.equal(p.resolve({ claudeAccount: "acc_1" }, Date.now() - 60_000), "default", "moves off the limited account");
  assert.equal(p.peek(), "default", "new chats avoid it too");
  assert.deepEqual(p.alternative("acc_1"), { account: "default", label: p.label("default") });
  p.limited("default", Date.now() + 2 * H);
  assert.equal(p.alternative("acc_1"), null, "no alternative when every account is limited");
  assert.equal(p.resolve({ claudeAccount: "acc_1" }, Date.now() - 60_000), "acc_1", "all full: stays, it frees up first");
});

test("a signed-out default login's account signed in again takes the default login back (#1084, #1096)", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-add-"));
  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(data, "default");
  fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@x" } }));
  try {
    for (const signedIn of [true, false]) {
      const provider: AccountProvider = {
        loginAccount: async (dir) => {
          fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@x" } }));
          fs.writeFileSync(path.join(dir, ".credentials.json"), "fresh");
          return true;
        },
        accountStatus: async () => ({ loggedIn: true }), logoutAccount: async () => undefined, fetchPlanUsage: async () => null, signedIn: () => signedIn,
      };
      const settings: Record<string, unknown> = {};
      const moved: string[] = [];
      const p = new ClaudeAccountPool({
        getSetting: <T,>(key: string, fallback: T) => (key in settings ? settings[key] as T : fallback),
        setSetting: (key, value) => { settings[key] = value; },
        provider: () => provider, dataDir: data, defaultLimits: () => undefined, running: () => 0, changed: () => undefined, offline: true,
        loginMoved: (id) => moved.push(id),
      });
      p.add();
      await new Promise((r) => setTimeout(r, 20));
      if (signedIn) {
        assert.match(p.lastError ?? "", /already signed in/);
        assert.equal(p.list().length, 1);
        assert.deepEqual(p.rows(), p.list());
      } else {
        assert.equal(p.lastError, null);
        assert.deepEqual(p.ids(), [], "no second row for the same account");
        assert.equal(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json"), "utf8"), "fresh", "the default folder has the new login");
        assert.deepEqual(moved, ["default"]);
      }
    }
  } finally {
    if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevConfig;
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test("adding again replaces a sign-in whose browser was closed, and cancel ends it", async () => {
  const signals: AbortSignal[] = [];
  const provider: AccountProvider = {
    // Like `claude auth login` after the browser is closed: it never ends until stopped.
    loginAccount: (_dir, signal) => new Promise((resolve) => {
      signals.push(signal!);
      signal!.addEventListener("abort", () => resolve(false));
    }),
    accountStatus: async () => null, logoutAccount: async () => undefined, fetchPlanUsage: async () => null, signedIn: () => true,
  };
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-add-"));
  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(data, "default");
  try {
    const settings: Record<string, unknown> = {};
    const p = new ClaudeAccountPool({
      getSetting: <T,>(key: string, fallback: T) => (key in settings ? settings[key] as T : fallback),
      setSetting: (key, value) => { settings[key] = value; },
      provider: () => provider, dataDir: data, defaultLimits: () => undefined, running: () => 0, changed: () => undefined, offline: true,
    });
    p.add();
    const first = p.adding;
    p.add();
    assert.ok(signals[0].aborted, "the stuck sign-in is stopped");
    assert.notEqual(p.adding, first);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(p.adding, "the old sign-in ending does not clear the new one");
    assert.equal(p.lastError, null);
    p.cancelAdd();
    assert.ok(signals[1].aborted);
    assert.equal(p.adding, null);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(p.lastError, null);
    assert.equal(p.multi(), false);
  } finally {
    if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevConfig;
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test("a sign-in from another device shows the page's URL and takes its code (#1087)", async () => {
  const codes: string[] = [];
  let finish: (ok: boolean) => void = () => {};
  const provider: AccountProvider = {
    loginAccount: (_dir, signal, onUrl) => new Promise((resolve) => {
      finish = resolve;
      signal!.addEventListener("abort", () => resolve(false));
      onUrl?.("https://claude.ai/oauth/authorize?x=1", (code) => codes.push(code));
    }),
    accountStatus: async () => null, logoutAccount: async () => undefined, fetchPlanUsage: async () => null, signedIn: () => true,
  };
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-add-"));
  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(data, "default");
  try {
    const settings: Record<string, unknown> = {};
    const p = new ClaudeAccountPool({
      getSetting: <T,>(key: string, fallback: T) => (key in settings ? settings[key] as T : fallback),
      setSetting: (key, value) => { settings[key] = value; },
      provider: () => provider, dataDir: data, defaultLimits: () => undefined, running: () => 0, changed: () => undefined, offline: true,
    });
    assert.throws(() => p.pasteCode("abc"), /No Claude sign-in is waiting/);
    p.add({ remote: true });
    assert.equal(p.addUrl, "https://claude.ai/oauth/authorize?x=1");
    p.pasteCode("abc");
    assert.deepEqual(codes, ["abc"]);
    finish(false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(p.addUrl, null, "the URL goes once the sign-in ends");
    assert.throws(() => p.pasteCode("abc"), /No Claude sign-in is waiting/);
    p.add();
    assert.equal(p.addUrl, null, "a sign-in on this machine has no URL to show");
    p.cancelAdd();
  } finally {
    if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevConfig;
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test("an added account whose login is gone shows as signed out, takes no chats, and signs in again in place (#1096)", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-relogin-"));
  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(data, "default");
  fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@x" } }));
  let defaultIn = true;
  const loggedIn = new Map<string, boolean>();
  try {
    const provider: AccountProvider = {
      loginAccount: async (dir) => {
        fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "b@x" } }));
        fs.writeFileSync(path.join(dir, ".credentials.json"), `login ${dir}`);
        return true;
      },
      accountStatus: async (dir) => ({ loggedIn: loggedIn.get(dir) ?? true }), logoutAccount: async () => undefined, fetchPlanUsage: async () => null,
      signedIn: () => defaultIn,
    };
    const settings: Record<string, unknown> = {};
    const moved: string[] = [];
    const deps = {
      getSetting: <T,>(key: string, fallback: T) => (key in settings ? settings[key] as T : fallback),
      setSetting: (key: string, value: unknown) => { settings[key] = value; },
      provider: () => provider, dataDir: data, defaultLimits: () => undefined, running: () => 0, changed: () => undefined,
      loginMoved: (id: string) => moved.push(id),
    };
    const p = new ClaudeAccountPool({ ...deps, offline: true });
    p.add();
    await new Promise((r) => setTimeout(r, 20));
    const [id] = p.ids();
    const dir = p.dir(id)!;
    // checkLogin asks Claude Code; offline pools skip it, so ask through a live one on the same settings.
    const live = new ClaudeAccountPool(deps);
    live.dispose();
    loggedIn.set(dir, false);
    await live.checkLogin(id);
    assert.deepEqual(live.list().map((a) => a.id), ["default"], "not picked for chats");
    assert.deepEqual(live.rows().map((a) => [a.id, a.signedOut ?? false]), [["default", false], [id, true]]);
    assert.equal(live.isAccount(id), false);
    // A plain Add with the same email goes into that row instead of clashing with it.
    loggedIn.delete(dir);
    live.add();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(live.lastError, null);
    assert.deepEqual(live.ids(), [id]);
    assert.equal(live.rows().find((a) => a.id === id)?.signedOut, undefined);
    assert.match(fs.readFileSync(path.join(dir, ".credentials.json"), "utf8"), /^login /);
    assert.ok(moved.includes(id));
    // The default signs out; its email is now on an added row: adopt takes that login back.
    fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "b@x" } }));
    defaultIn = false;
    assert.equal(live.signedInTwin(), id);
    live.adopt(id);
    assert.deepEqual(live.ids(), []);
    assert.equal(fs.existsSync(dir), false);
    assert.match(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json"), "utf8"), /^login /);
    live.dispose();
  } finally {
    if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevConfig;
    fs.rmSync(data, { recursive: true, force: true });
  }
});
