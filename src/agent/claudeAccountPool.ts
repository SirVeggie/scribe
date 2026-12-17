import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { log } from "../log.js";
import { claudeBillingSource, claudePlanSnapshot } from "./claudeUsage.js";
import {
  DEFAULT_ACCOUNT, accountDir, accountScore, accountsRoot, cleanAccountsState, combineLimits, pickAccount, planLabel, planWeight,
  moveLogin, prepareProfile, readAccountProfile, removeProfile, swapLogin, type ClaudeAccount, type ClaudeAccountsState, type PickCandidate,
} from "./claudeAccounts.js";
import { livePlanLimits, nextRefreshAt } from "./planLimits.js";
import { isPlainRecord, type PlanLimits, type Thread } from "./types.js";

/** What the pool needs from Claude's provider: logins and usage reads per config folder. */
export type AccountProvider = {
  loginAccount(dir: string, signal?: AbortSignal, onUrl?: (url: string, sendCode: (code: string) => void) => void): Promise<boolean>;
  accountStatus(dir: string): Promise<{ loggedIn: boolean } | null>;
  logoutAccount(id: string, dir: string): Promise<void>;
  fetchPlanUsage(dir?: string): Promise<unknown | null>;
  /** Whether the default login is signed in, as last checked; null when not checked yet. */
  signedIn(): boolean | null;
};

export type PoolDeps = {
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
  provider: () => AccountProvider;
  dataDir: string;
  /** The default account's usage (the host's own Claude snapshot). */
  defaultLimits: () => PlanLimits | undefined;
  /** Claude chats running now on an account. */
  running: (account: string) => number;
  /** Accounts, their usage or the pick changed. */
  changed: () => void;
  /** A fresh sign-in replaced an account's login (#1096); DEFAULT_ACCOUNT: Claude Code's own. */
  loginMoved?: (account: string) => void;
  /** A reading an account's server sent, for its 5-hour window start (#926). */
  observed?: (account: string, limits: PlanLimits) => void;
  /** No logins or usage reads (fake agents in tests). */
  offline?: boolean;
};

export type AccountView = {
  id: string;
  email?: string;
  plan?: string;
  weight: number;
  default: boolean;
  /** A login that is gone (the default's, or an added one's #1096): shown in the accounts popup, never picked for a chat. */
  signedOut?: true;
  limits?: PlanLimits;
};

/** A chat's account sticks while its prompt cache can still be warm; after that it may move. */
const STICKY_MS = 60 * 60 * 1000;
const MIN_FETCH_GAP_MS = 60_000;

/**
 * Several Claude subscriptions (#452): the added accounts, which one each new chat runs on, and their
 * usage. With no added account it stays out of the way: chats run on the default login as before.
 */
export class ClaudeAccountPool {
  private state: ClaudeAccountsState;
  private limits: Record<string, PlanLimits>;
  private fetchedAt = new Map<string, number>();
  private timers = new Map<string, NodeJS.Timeout>();
  private fetching = new Map<string, Promise<void>>();
  /** Each added account's last usage read; limits null when the read failed. */
  private reads = new Map<string, { at: number; limits: PlanLimits | null }>();
  /** Added accounts whose login is gone (#1096): Claude Code signed them out, or a refresh failed. */
  private loggedOut = new Set<string>();
  /** Accounts a chat hit the usage limit on, until the reset (#920): their last reading can still look roomy. */
  private limitedUntil = new Map<string, number>();
  /** An account being signed in: its id until the browser sign-in ends. */
  adding: string | null = null;
  private addAbort: AbortController | null = null;
  /** A sign-in started from another device's UI (#1087): the page to open there, and where its code goes. */
  addUrl: string | null = null;
  addRemote = false;
  private addCode: ((code: string) => void) | null = null;
  /** What went wrong with the last sign-in, for the accounts popup. */
  lastError: string | null = null;

  constructor(private deps: PoolDeps) {
    const saved = cleanAccountsState(deps.getSetting("claudeAccounts", null));
    // Each folder is derived again: a data folder copied from Windows keeps C:\Users\..., which Linux reads as a relative path.
    this.state = cleanAccountsState({ ...saved, accounts: saved.accounts.filter((a) => /^[\w-]+$/.test(a.id)).map((a) => ({ ...a, dir: accountDir(deps.dataDir, a.id) })) });
    if (JSON.stringify(this.state) !== JSON.stringify(saved)) this.save();
    const savedLimits = deps.getSetting<Record<string, PlanLimits>>("claudeAccountLimits", {});
    this.limits = Object.fromEntries(Object.entries(savedLimits).filter(([id]) => this.state.accounts.some((a) => a.id === id)));
    if (!deps.offline) {
      for (const a of this.state.accounts) this.schedule(a.id, 5_000);
      this.sweepFolders();
    }
  }

  /** Folders of sign-ins that never finished (the daemon stopped meanwhile). */
  private sweepFolders(): void {
    const root = accountsRoot(this.deps.dataDir);
    try {
      for (const name of fs.readdirSync(root)) {
        if (/^acc_[0-9a-f]+$/.test(name) && !this.state.accounts.some((a) => a.id === name)) removeProfile(path.join(root, name));
      }
    } catch {
      /* no folder yet */
    }
  }

  /** True once an account has been added: chats are then spread over several. */
  multi(): boolean {
    return this.state.accounts.length > 0;
  }

  /** The added accounts' ids. */
  ids(): string[] {
    return this.state.accounts.map((a) => a.id);
  }

  /** An added account's config folder. */
  dir(id: string): string | undefined {
    return this.account(id)?.dir ?? undefined;
  }

  get use(): string {
    return this.state.use;
  }

  private account(id: string | undefined): ClaudeAccount | null {
    return id ? this.state.accounts.find((a) => a.id === id) ?? null : null;
  }

  private valid(id: string | undefined): id is string {
    return id === DEFAULT_ACCOUNT ? this.deps.provider().signedIn() !== false : Boolean(id && this.account(id) && !this.loggedOut.has(id));
  }

  /** The environment a session on this account starts with. Refreshes the folder's shared files first. */
  env(id: string | undefined): Record<string, string> {
    const acc = this.account(id);
    if (!acc?.dir) return {};
    if (!path.isAbsolute(acc.dir)) {
      log(`Claude account folder ${acc.dir} is not an absolute path; the session runs on the default account`);
      return {};
    }
    try {
      prepareProfile(acc.dir);
    } catch (err) {
      log(`Claude account folder ${acc.dir}: ${(err as Error).message}`);
    }
    return { CLAUDE_CONFIG_DIR: acc.dir };
  }

  /** Every account with its plan and live usage, default first. */
  list(): AccountView[] {
    const base = readAccountProfile(null);
    const rows: AccountView[] = [];
    if (this.deps.provider().signedIn() !== false) {
      const limits = this.deps.defaultLimits();
      rows.push({ id: DEFAULT_ACCOUNT, default: true, weight: planWeight(base), ...(base.email ? { email: base.email } : {}),
        ...(planLabel(base) ? { plan: planLabel(base) } : {}), ...(limits ? { limits: livePlanLimits(limits) } : {}) });
    }
    for (const a of this.state.accounts) {
      if (this.loggedOut.has(a.id)) continue;
      const limits = this.limits[a.id];
      rows.push({ id: a.id, default: false, weight: planWeight(a), ...(a.email ? { email: a.email } : {}),
        ...(planLabel(a) ? { plan: planLabel(a) } : {}), ...(limits ? { limits: livePlanLimits(limits) } : {}) });
    }
    return rows;
  }

  /**
   * The accounts popup's rows: list() with signed-out logins kept as rows, so the popup says they
   * are signed out (and offers to sign them in again) instead of dropping them.
   */
  rows(): AccountView[] {
    const live = this.list();
    const out = (id: string, email: string | undefined, def: boolean): AccountView => ({ id, default: def, signedOut: true, weight: 0, ...(email ? { email } : {}) });
    const first = this.deps.provider().signedIn() === false ? out(DEFAULT_ACCOUNT, readAccountProfile(null).email, true) : live.find((r) => r.default);
    const added = this.state.accounts.map((a) => (this.loggedOut.has(a.id) ? out(a.id, a.email, false) : live.find((r) => r.id === a.id)));
    return [first, ...added].filter((r): r is AccountView => Boolean(r));
  }

  /** An added account signed in with the signed-out default login's email (#1096): its login can become the default's again. */
  signedInTwin(): string | null {
    if (this.deps.provider().signedIn() !== false) return null;
    const email = readAccountProfile(null).email?.toLowerCase();
    return (email && this.state.accounts.find((a) => !this.loggedOut.has(a.id) && a.email?.toLowerCase() === email)?.id) || null;
  }

  /**
   * Make an added account's login Claude Code's own again and forget the account (#1096): for a
   * signed-out default login whose account was added again. Returns its usage, now the default's.
   * The caller checks that no chat runs on either.
   */
  adopt(id: string): PlanLimits | undefined {
    const acc = this.account(id);
    if (!acc?.dir) throw new Error("No such Claude account.");
    moveLogin(acc.dir, null);
    const theirs = this.limits[id];
    if (this.state.use === id) this.state.use = DEFAULT_ACCOUNT;
    removeProfile(acc.dir);
    this.forget(id);
    this.deps.loginMoved?.(DEFAULT_ACCOUNT);
    return theirs;
  }

  /** Ask Claude Code whether an added account is still signed in (#1096): one that is not takes no chats. */
  async checkLogin(id: string): Promise<void> {
    const acc = this.account(id);
    if (!acc?.dir || this.deps.offline) return;
    const status = await this.deps.provider().accountStatus(acc.dir).catch(() => null);
    if (!status || !this.account(id) || status.loggedIn !== this.loggedOut.has(id)) return;
    if (status.loggedIn) this.loggedOut.delete(id);
    else this.loggedOut.add(id);
    log(`Claude account ${acc.email ?? id}: ${status.loggedIn ? "signed in" : "signed out"}`);
    this.deps.changed();
  }

  label(id: string | undefined): string {
    const row = this.list().find((r) => r.id === (id ?? DEFAULT_ACCOUNT));
    return row?.email ?? (id === DEFAULT_ACCOUNT || !id ? "the default account" : "another account");
  }

  /** The default account's live usage averaged with the added ones', and the next chat's pick; null with only one account. */
  combined(): PlanLimits | null {
    if (!this.multi()) return null;
    const out = combineLimits(this.list().map((r) => ({ id: r.id, weight: r.weight, ...(r.email ? { email: r.email } : {}), ...(r.plan ? { plan: r.plan } : {}),
      ...(r.limits ? { limits: r.limits } : {}) })));
    const next = out && this.peek();
    return out && next ? { ...out, nextAccount: next } : out;
  }

  private candidates(exclude?: string): PickCandidate[] {
    return this.list().filter((r) => r.id !== exclude).map((r) => {
      const until = this.limitedUntil.get(r.id);
      return { id: r.id, weight: r.weight, running: this.deps.running(r.id), lastPickedAt: this.state.picked[r.id],
        ...(r.limits ? { limits: r.limits } : {}), ...(until ? { limitedUntil: until } : {}) };
    });
  }

  /** A chat on this account hit its usage limit: it takes no chats until the reset while another has room. */
  limited(id: string | undefined, resetsAt: number, now = Date.now()): void {
    if (!this.multi() || resetsAt <= now) return;
    const key = id ?? DEFAULT_ACCOUNT;
    if ((this.limitedUntil.get(key) ?? 0) >= resetsAt) return;
    this.limitedUntil.set(key, resetsAt);
    this.deps.changed();
  }

  /** Whether an account is full now while another still has room. */
  private fullWhileOthersOpen(id: string, now: number): boolean {
    const all = this.candidates();
    const own = all.find((c) => c.id === id);
    return Boolean(own && accountScore(own, now) === null && all.some((c) => c.id !== id && accountScore(c, now) !== null));
  }

  /**
   * The account a chat's next session runs on. One account: none (the default, as before). Pinned:
   * that one. A chat keeps its account while its cache may be warm, and otherwise gets the pick.
   */
  resolve(thread: Pick<Thread, "claudeAccount">, idleSince: number | null, now = Date.now()): string | undefined {
    if (!this.multi()) return undefined;
    if (this.state.use !== "distribute" && this.valid(this.state.use)) return this.state.use;
    const current = thread.claudeAccount;
    // A warm cache is not worth waiting out a usage limit for when another account has room (#920).
    if (this.valid(current) && (idleSince == null || now - idleSince < STICKY_MS) && !this.fullWhileOthersOpen(current, now)) return current;
    const picked = pickAccount(this.candidates(), now) ?? DEFAULT_ACCOUNT;
    if (picked !== current) {
      this.state.picked = { ...this.state.picked, [picked]: now };
      this.save();
    }
    return picked;
  }

  /** The pick for a chat about to start, without counting it as picked (spare sessions). */
  peek(now = Date.now()): string | undefined {
    if (!this.multi()) return undefined;
    if (this.state.use !== "distribute" && this.valid(this.state.use)) return this.state.use;
    return pickAccount(this.candidates(), now) ?? DEFAULT_ACCOUNT;
  }

  /** Another account with room now, for a chat whose account hit its limit; null when none or pinned. */
  alternative(current: string | undefined, now = Date.now()): { account: string; label: string } | null {
    if (!this.multi() || this.state.use !== "distribute") return null;
    const open = this.candidates(current ?? DEFAULT_ACCOUNT).filter((c) => accountScore(c, now) !== null);
    const id = pickAccount(open, now);
    return id ? { account: id, label: this.label(id) } : null;
  }

  isAccount(id: string): boolean {
    return this.valid(id);
  }

  setUse(use: string): void {
    if (use !== "distribute" && !this.valid(use)) throw new Error("No such Claude account.");
    this.state.use = use;
    this.save();
    this.deps.changed();
  }

  /**
   * Whose usage a reading is (#987): the account whose email it names, else the account its session
   * ran on (undefined: the default). A spare session's draft, or a chat that changed account, may not
   * name the account that read it; its email does. Null: an email no signed-in account has.
   */
  owner(limits: PlanLimits, account: string | undefined): string | null {
    if (!this.multi()) return DEFAULT_ACCOUNT;
    const email = limits.billingSource?.email?.toLowerCase();
    const named = email ? this.state.accounts.find((a) => a.email?.toLowerCase() === email) : undefined;
    if (named) return named.id;
    const defaultEmail = email ? this.defaultEmail() : undefined;
    if (email && defaultEmail) return defaultEmail === email ? DEFAULT_ACCOUNT : null;
    return account && this.account(account) ? account : DEFAULT_ACCOUNT;
  }

  private defaultEmailRead = { at: 0, email: undefined as string | undefined };
  /** The default login's email, read again at most every 10 s: rate limit events come often. */
  private defaultEmail(): string | undefined {
    const now = Date.now();
    if (now - this.defaultEmailRead.at > 10_000) this.defaultEmailRead = { at: now, email: readAccountProfile(null).email?.toLowerCase() };
    return this.defaultEmailRead.email;
  }

  /** A turn on an added account reported usage. Older or empty readings are left out. */
  record(id: string, next: PlanLimits): void {
    if (!this.account(id)) return;
    const merged = mergeClaudeLimits(this.limits[id], next);
    if (!merged) return;
    if (merged.fresh) this.deps.observed?.(id, next);
    this.commit(id, merged.limits);
  }

  private commit(id: string, limits: PlanLimits): void {
    this.limits = { ...this.limits, [id]: limits };
    this.deps.setSetting("claudeAccountLimits", this.limits);
    this.schedule(id);
    this.deps.changed();
  }

  /** Read an added account's usage without a model message, at most once a minute. */
  refresh(id: string): Promise<void> {
    const acc = this.account(id);
    if (!acc?.dir || this.deps.offline) return Promise.resolve();
    if (!path.isAbsolute(acc.dir)) {
      log(`Claude account folder ${acc.dir} is not an absolute path; its usage is not read`);
      return Promise.resolve();
    }
    const running = this.fetching.get(id);
    if (running) return running;
    const since = Date.now() - (this.fetchedAt.get(id) ?? 0);
    if (since < MIN_FETCH_GAP_MS) {
      this.schedule(id, MIN_FETCH_GAP_MS - since);
      return Promise.resolve();
    }
    this.fetchedAt.set(id, Date.now());
    const dir = acc.dir;
    const job = (async () => {
      const before = this.limits[id];
      const value = await this.deps.provider().fetchPlanUsage(dir).catch(() => null);
      if (!this.account(id)) return;
      if (!value) await this.checkLogin(id);
      else if (this.loggedOut.delete(id)) this.deps.changed();
      const wrapper = isPlainRecord(value) ? value : {};
      const parsed = claudePlanSnapshot(wrapper.report, claudeBillingSource(wrapper.billingSource), Date.now(), before);
      this.reads.set(id, { at: Date.now(), limits: value ? parsed : null });
      if (value) this.deps.observed?.(id, parsed);
      if (this.limits[id] !== before) return;
      if (parsed.availability === "available" || before?.availability !== "available") this.commit(id, parsed);
    })().finally(() => {
      this.fetching.delete(id);
      this.schedule(id);
    });
    this.fetching.set(id, job);
    return job;
  }

  /** A fresh usage read of an added account, or null (failed, or read too recently to read again). */
  async read(id: string): Promise<PlanLimits | null> {
    const asked = Date.now();
    await this.refresh(id);
    const last = this.reads.get(id);
    return last && last.at >= asked - MIN_FETCH_GAP_MS ? last.limits : null;
  }

  /** Read again when a window resets (or after delay). */
  private schedule(id: string, delay?: number): void {
    if (this.deps.offline) return;
    const old = this.timers.get(id);
    if (old) clearTimeout(old);
    this.timers.delete(id);
    const at = nextRefreshAt(this.limits[id]);
    const wait = delay ?? (at == null ? null : Math.max(MIN_FETCH_GAP_MS, at - Date.now() + 2000));
    if (wait == null) return;
    const timer = setTimeout(() => void this.refresh(id), Math.min(wait, 7 * 24 * 60 * 60 * 1000));
    timer.unref?.();
    this.timers.set(id, timer);
  }

  /**
   * Start the browser sign-in for another account. It joins the list once signed in. Closing the
   * browser does not end Claude Code's sign-in, so adding again replaces one still waiting.
   * remote: started from another device's UI (#1087), whose browser can't reach this machine's
   * callback: the sign-in page's URL shows there (addUrl) and its code comes back through pasteCode.
   * into: a signed-out row signed in again (#1096), DEFAULT_ACCOUNT for Claude Code's own login. A
   * plain add of a signed-out row's email goes there too, instead of making a second row for it.
   */
  add(options: { remote?: boolean; into?: string } = {}): void {
    if (options.into && options.into !== DEFAULT_ACCOUNT && !this.account(options.into)) throw new Error("No such Claude account.");
    this.cancelAdd();
    const abort = new AbortController();
    this.addAbort = abort;
    const id = `acc_${crypto.randomBytes(5).toString("hex")}`;
    const dir = accountDir(this.deps.dataDir, id);
    prepareProfile(dir);
    this.adding = id;
    this.addRemote = Boolean(options.remote);
    this.lastError = null;
    this.deps.changed();
    const provider = this.deps.provider();
    const onUrl = options.remote ? (url: string, sendCode: (code: string) => void) => {
      if (this.adding !== id) return;
      this.addUrl = url;
      this.addCode = sendCode;
      this.deps.changed();
    } : undefined;
    void provider.loginAccount(dir, abort.signal, onUrl)
      .then(async (ok) => {
        const status = ok && !abort.signal.aborted ? await provider.accountStatus(dir) : null;
        if (!status?.loggedIn) {
          if (!abort.signal.aborted) this.lastError = "The sign-in did not finish.";
          removeProfile(dir);
          return;
        }
        const profile = readAccountProfile(dir);
        const email = profile.email?.toLowerCase();
        const same = (other: string | undefined) => Boolean(email && other?.toLowerCase() === email);
        const defaultOut = provider.signedIn() === false;
        const into = options.into ?? (defaultOut && same(readAccountProfile(null).email) ? DEFAULT_ACCOUNT
          : this.state.accounts.find((a) => this.loggedOut.has(a.id) && same(a.email))?.id);
        // A signed-out login keeps its email in .claude.json (#1084): it is not a sign-in to clash with.
        const known = [defaultOut || into === DEFAULT_ACCOUNT ? undefined : readAccountProfile(null).email,
          ...this.state.accounts.filter((a) => a.id !== into && !this.loggedOut.has(a.id)).map((a) => a.email)];
        if (known.some(same)) {
          // Only the folder goes: logging this copy out could end the other login's session too.
          this.lastError = `${profile.email} is already signed in. Sign in with another Claude account.`;
          removeProfile(dir);
          return;
        }
        if (into) {
          this.relogin(into, dir, profile);
          removeProfile(dir);
          return;
        }
        this.state.accounts = [...this.state.accounts, { id, dir, ...profile, addedAt: Date.now() }];
        this.save();
        void this.refresh(id);
      })
      .catch((err) => {
        this.lastError = (err as Error).message;
        try {
          removeProfile(dir);
        } catch {
          /* leave it */
        }
      })
      .finally(() => {
        if (this.adding !== id) return;
        this.adding = null;
        this.addAbort = null;
        this.addUrl = null;
        this.addCode = null;
        this.addRemote = false;
        this.deps.changed();
      });
  }

  /** A fresh sign-in (in its own folder) takes over a signed-out row's login (#1096). */
  private relogin(id: string, dir: string, profile: Pick<ClaudeAccount, "email" | "orgName" | "plan" | "tier">): void {
    if (id === DEFAULT_ACCOUNT) {
      moveLogin(dir, null);
      this.deps.loginMoved?.(DEFAULT_ACCOUNT);
      return;
    }
    const acc = this.account(id);
    if (!acc?.dir) return;
    moveLogin(dir, acc.dir);
    const { email: _e, orgName: _o, plan: _p, tier: _t, ...rest } = acc;
    this.state.accounts = this.state.accounts.map((a) => (a.id === id ? { ...rest, ...profile } : a));
    this.loggedOut.delete(id);
    this.fetchedAt.delete(id);
    this.save();
    this.deps.loginMoved?.(id);
    void this.refresh(id);
  }

  /** The code the sign-in page shows, for a sign-in started from another device (#1087). */
  pasteCode(code: string): void {
    if (!this.addCode) throw new Error("No Claude sign-in is waiting for a code. Start it again.");
    this.addCode(code);
  }

  /** Stop a sign-in still waiting for the browser. */
  cancelAdd(): void {
    if (!this.addAbort) return;
    this.addAbort.abort();
    this.addAbort = null;
    this.adding = null;
    this.addUrl = null;
    this.addCode = null;
    this.addRemote = false;
    this.lastError = null;
    this.deps.changed();
  }

  /**
   * Make an added account Claude Code's own login (#452): it trades sign-ins with the default folder,
   * which the Claude Code CLI uses. The ids keep their folders, so their profiles, the pinned account
   * and pick times trade places too. Returns the added account's usage, which now belongs to the
   * default; the default's goes to the added one. The caller checks that no chat runs on either.
   */
  swapWithDefault(id: string, defaultLimits: PlanLimits | undefined): PlanLimits | undefined {
    const acc = this.account(id);
    if (!acc?.dir) throw new Error("No such Claude account.");
    const before = readAccountProfile(null);
    swapLogin(acc.dir);
    const { email: _e, orgName: _o, plan: _p, tier: _t, ...rest } = acc;
    const next: ClaudeAccount = { ...rest, ...before };
    this.state.accounts = this.state.accounts.map((a) => (a.id === id ? next : a));
    const trade = (value: string) => (value === id ? DEFAULT_ACCOUNT : value === DEFAULT_ACCOUNT ? id : value);
    this.state.use = trade(this.state.use);
    this.state.picked = Object.fromEntries(Object.entries(this.state.picked).map(([k, v]) => [trade(k), v]));
    const theirs = this.limits[id];
    const { [id]: _old, ...others } = this.limits;
    this.limits = defaultLimits ? { ...others, [id]: defaultLimits } : others;
    this.deps.setSetting("claudeAccountLimits", this.limits);
    this.save();
    this.schedule(id, MIN_FETCH_GAP_MS);
    this.deps.changed();
    return theirs;
  }

  /** Log an added account out and forget it. The caller checks that no chat runs on it. */
  async remove(id: string): Promise<void> {
    const acc = this.account(id);
    if (!acc?.dir) throw new Error("No such Claude account.");
    await this.deps.provider().logoutAccount(id, acc.dir).catch((err) => log(`Claude account log out: ${(err as Error).message}`));
    removeProfile(acc.dir);
    this.forget(id);
  }

  /** Drop an added account from the list; its folder is already gone. */
  private forget(id: string): void {
    this.state.accounts = this.state.accounts.filter((a) => a.id !== id);
    if (this.state.use === id) this.state.use = "distribute";
    this.loggedOut.delete(id);
    this.reads.delete(id);
    const { [id]: _gone, ...rest } = this.state.picked;
    this.state.picked = rest;
    const { [id]: _limits, ...left } = this.limits;
    this.limits = left;
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
    this.deps.setSetting("claudeAccountLimits", this.limits);
    this.save();
    this.deps.changed();
  }

  private save(): void {
    this.deps.setSetting("claudeAccounts", this.state);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}

/**
 * A new Claude usage reading on top of the last: windows it names replace theirs, newer extra usage
 * and overage win. Null when it says nothing (not a subscription reading, or an older one).
 */
export function mergeClaudeLimits(previous: PlanLimits | undefined, next: PlanLimits): { limits: PlanLimits; fresh: boolean } | null {
  // Empty/API-only reports cannot erase a known subscription quota, nor can an old query replay.
  if (next.availability !== "available") return null;
  if (previous && next.at < previous.at) {
    // Overage-only events retain the query's old window timestamp.
    if ((next.overageAt ?? 0) > Math.max(previous.at, previous.overageAt ?? 0)) {
      return { limits: { ...previous, overage: next.overage, overageAt: next.overageAt }, fresh: false };
    }
    return null;
  }
  const windows = new Map((previous?.windows ?? []).map((w) => [w.id, w]));
  for (const window of next.windows) windows.set(window.id, window);
  const merged = { ...previous, ...next, windows: [...windows.values()] };
  // Rate-limit events always carry a status; a newer reading without one is a full /usage read.
  if (next.status === undefined) delete merged.status;
  if ((previous?.extraUsage?.at ?? 0) > (next.extraUsage?.at ?? 0)) merged.extraUsage = previous?.extraUsage;
  if ((previous?.overageAt ?? 0) > (next.overageAt ?? 0)) {
    merged.overage = previous?.overage;
    merged.overageAt = previous?.overageAt;
  }
  return { limits: merged, fresh: true };
}

/** What a chat is told when it goes on with another account after a usage limit. */
export const SWITCHED_ACCOUNT_PROMPT = "A usage limit stopped your last turn, so this chat now goes on with another Claude account. Go on where you left off: check your task and the work you have done so far, then finish it as before.";
