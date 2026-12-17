/* Agent chat: sidebar pane, floating dock, and full-window views over one set of threads. */
(() => {
  const R = window.AgentRender;
  const { el, icon, button } = R;
  const app = () => window.scribeApp;

  /** Chat preferences the daemon keeps and settings sync shares (#1023); the rest stays in localStorage. */
  const sharedPrefs = () => window.scribeAppearance || localStorage;
  const LS = {
    side: "scribe.agent.sideOpen",
    width: "scribe.agent.width",
    current: "scribe.agent.current",
    dock: "scribe.agent.dockShown",
    dockPicks: "scribe.agent.dockPicks",
    filter: "scribe.agent.filter",
    reasoning: "scribe.agent.reasoningOpen",
    button: "scribe.agent.showButton",
    emptyEnter: "scribe.agent.emptyEnter",
    sendKey: "scribe.agent.sendKey",
    runningSend: "scribe.agent.runningSend",
    tips: "scribe.agent.showTips",
    presets: "scribe.agent.showPresets",
    hidePage: "scribe.agent.hidePageThreads",
    compact: "scribe.agent.compactThreads",
    dockCompact: "scribe.agent.dockCompactThreads",
    dockHidePage: "scribe.agent.dockHidePageThreads",
    spaceLists: "scribe.agent.spaceLists",
    collapsed: "scribe.agent.collapsedGroups",
    fullSide: "scribe.agent.fullSideWidth",
    searchRank: "scribe.agent.searchRank",
    searchHelpers: "scribe.agent.searchHelpers",
  };
  /** What Enter on an empty composer does with a queued message while a turn runs. */
  const EMPTY_ENTER = [
    { id: "steer", label: "Steer, then send" },
    { id: "send", label: "Send now" },
  ];

  /** What sending does while a turn runs: wait in the queue, or steer into the turn ahead of the queue (#963). Alt+Enter does the other. */
  const RUNNING_SEND = [
    { id: "queue", label: "Queue" },
    { id: "steer", label: "Steer" },
  ];

  /** Plain Enter sends, or only Ctrl+Enter. Shift+Enter is always a new line; Ctrl+Enter always sends. */
  const SEND_KEY = [
    { id: "enter", label: "Enter" },
    { id: "mod", label: "Ctrl+Enter" },
  ];

  /** The thread list shows each thread on one line: status, provider, title and changes (Agent settings). */
  function compactThreads() {
    return sharedPrefs().getItem(LS.compact) === "1";
  }

  /** The floating chat's thread picker has its own Compact switch. */
  function dockCompact() {
    return sharedPrefs().getItem(LS.dockCompact) === "1";
  }

  const LIST_FILTERS = ["here", "recent", "workspaces", "all", "archived"];

  /** Per space id: { filter, space } for the thread list, so each space keeps its own (#838). */
  function spaceLists() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS.spaceLists) || "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  }

  /**
   * Load the active space's thread list filter and Space switch when the space changed.
   * Without a space, the one saved filter applies. The old Space filter becomes All with the switch on.
   */
  function syncSpaceList() {
    const id = app()?.space?.()?.id || null;
    if (S.listSpace === id) return;
    S.listSpace = id;
    const saved = id ? spaceLists()[id] : null;
    const plain = localStorage.getItem(LS.filter);
    const filter = saved ? saved.filter : plain === "space" ? "all" : plain;
    S.filter = LIST_FILTERS.includes(filter) ? filter : "here";
    S.spaceOnly = Boolean(id && (saved ? saved.space : plain === "space"));
  }

  function saveSpaceList() {
    const id = S.listSpace;
    if (!id) {
      localStorage.setItem(LS.filter, S.filter);
      return;
    }
    const all = spaceLists();
    all[id] = { filter: S.filter, space: S.spaceOnly };
    localStorage.setItem(LS.spaceLists, JSON.stringify(all));
  }

  /** The active space's id while the Space switch is on: both thread lists then show only threads started there. */
  function spaceFilterId() {
    syncSpaceList();
    return S.spaceOnly ? S.listSpace : null;
  }

  function emptyEnter() {
    return sharedPrefs().getItem(LS.emptyEnter) === "send" ? "send" : "steer";
  }

  /** Empty Enter acts on the waiting steered message, else the first queued one. */
  function emptyEnterTarget(threadId) {
    const items = S.details.get(threadId)?.items || [];
    if (items.some((it) => it.kind === "user" && it.editing)) return null;
    const waiting = items.find((it) => it.kind === "user" && it.steer === "waiting");
    if (waiting) return { id: waiting.id, action: "send-now" };
    const queued = items.find((it) => it.kind === "user" && it.turnId == null && !it.dropped && !it.steer);
    if (queued) return { id: queued.id, action: emptyEnter() === "send" ? "send-now" : "steer" };
    return null;
  }

  /** What the hover button on this queued or waiting message does. None while another is already steering. */
  function queuedItemAction(threadId, item) {
    if ((S.details.get(threadId)?.items || []).some((it) => it.kind === "user" && it.editing)) return null;
    if (item.steer === "waiting") return "send-now";
    if (item.steer || item.dropped || item.turnId) return null;
    const items = S.details.get(threadId)?.items || [];
    if (items.some((it) => it.kind === "user" && it.steer === "waiting")) return null;
    return emptyEnter() === "send" ? "send-now" : "steer";
  }

  function runningSend() {
    return sharedPrefs().getItem(LS.runningSend) === "steer" ? "steer" : "queue";
  }

  function sendKey() {
    return sharedPrefs().getItem(LS.sendKey) === "mod" ? "mod" : "enter";
  }

  function composerSendHint() {
    return sendKey() === "mod" ? "Ctrl+Enter to send · Shift+Enter for a new line" : "Enter to send · Shift+Enter for a new line";
  }

  function approvalFor(provider, p = prefs()) {
    return parseRung(p.approvals?.[provider] || p.approval) || "edits";
  }

  /** How a provider runs a thread, which follows its rung (#719): board on Read-only and Board, else code. For MCP servers' mode lists. */
  const MODES = [
    { id: "code", label: "Code" },
    { id: "board", label: "Read-only and Board" },
  ];
  /** A rung from older data: "ask" (Ask first) is Edits now. Null when it is none. Same as parseApproval in src/agent/types.ts. */
  function parseRung(id) {
    if (id === "ask") return "edits";
    return APPROVALS.some((a) => a.id === id) ? id : null;
  }
  const READ_RUNGS = new Set(["readonly", "board"]);
  function rungRank(id) {
    return APPROVALS.findIndex((a) => a.id === id);
  }
  /** The mode that goes with a rung. Same as settleAccess in src/agent/types.ts. */
  function accessMode(approval) {
    return READ_RUNGS.has(approval) ? "board" : "code";
  }
  /** Tool groups a custom mode can turn off (ModeCapability in src/agent/customModes.ts). */
  const MODE_TOOLS = [
    { id: "edit", label: "Edit files" },
    { id: "shell", label: "Shell commands" },
    { id: "web", label: "Web search and fetch" },
    { id: "subagents", label: "Subagents" },
    { id: "helpers", label: "Helper agents" },
    { id: "browser", label: "Browser tools" },
    { id: "threads", label: "Read other threads" },
  ];
  /** Optional app instructions (APP_INSTRUCTIONS in src/agent/prompt.ts), on unless listed in prefs.instructionsOff. */
  const APP_INSTRUCTIONS = [
    { id: "wrongThread", label: "Check a message that looks meant for another thread" },
    { id: "userSlip", label: "Point out a likely slip of yours before working around it", hint: "Such as a stale build you didn't restart or a forgotten step: the agent says so in a short line instead of adding code for it." },
    { id: "codeBlocks", label: "Name the language of code blocks" },
    { id: "threadTitle", label: "Name the thread, and rename it when its subject changes" },
  ];
  /** The access ladder (#719), lowest first: APPROVALS in src/agent/types.ts. */
  const APPROVALS = [
    { id: "readonly", label: "Read-only", detail: "Read files and pages; no commands, file edits or page changes" },
    { id: "board", label: "Board", detail: "Read files; create and change pages; no commands or file edits" },
    { id: "edits", label: "Edits", detail: "Accept edits in the workspace; ask before commands and edits outside it" },
    { id: "auto", label: "Auto review", detail: "A classifier approves safe calls and asks for the rest (Claude)" },
    { id: "full", label: "Full access", detail: "Approve everything automatically" },
  ];
  const WEB_MODES = [
    { id: "on", label: "Full", detail: "Web search and fetch on any site" },
    { id: "limited", label: "Limited", detail: "The web allowlist's domains without asking; the agent asks for others" },
    { id: "off", label: "Off", detail: "The agent asks before each web search or fetch" },
  ];
  /** Providers that actually apply Limited and Off. */
  function webEnforced(provider) {
    return provider === "claude" || provider === "cursor" || provider === "codex" || provider === "pi";
  }
  /** How long the transcript's spring takes to settle at the bottom, independent of the CSS entry duration. */
  const STICK_SPRING_MS = 600;
  /** How close to the bottom counts as pinned. Opening the queue dock shrinks the scroll by the dock's height, so this must be the hide/show hysteresis too. */
  const STICK_PX = 80;
  const WEB_UNENFORCED = "Not enforced on this provider: its own web tools stay on.";
  /** Cursor and Pi have no Limited search unless a SearXNG instance is set: the allowlist covers a fetch tool only. */
  const CURSOR_LIMITED = "Fetch from the web allowlist's domains; the agent asks for others; no web search";
  const SEARXNG_LIMITED = "Search and fetch the web allowlist's domains (search through your SearXNG); the agent asks for others";
  function scribeLimited() {
    return prefs().searxngUrl ? SEARXNG_LIMITED : CURSOR_LIMITED;
  }
  /** The Cursor SDK has no approval callback: every editing rung but Full access runs Cursor's Auto-review, which denies instead of asking. */
  const CURSOR_EDITS = "Would auto-edit; Cursor Auto-reviews instead (can't ask yet)";
  const CURSOR_REVIEW = "Auto-review approves safe calls and denies the rest; Cursor can't ask you yet";
  const CODEX_EDITS = "Approve file edits automatically; ask you for other actions that require approval";
  const CODEX_REVIEW = "Codex reviews actions that require approval; if denied, you can approve one retry through Auto-review. Actions allowed by the sandbox run normally; the mode's sandbox stays in place.";
  const CODEX_LIMITED = "Web search is off; Codex has no gated fetch for the allowlist";
  /** With the experimental host shell (Agent settings), Scribe runs Cursor's shell commands and asks first. */
  const CURSOR_HOST_EDITS = "Would auto-edit; Cursor asks before each shell command, Auto-reviews other tools";
  function approvalDetail(a, provider) {
    if (provider === "codex" && a.id === "readonly") return "Read files and pages; run commands in a read-only sandbox; no file edits or page changes";
    if (provider === "codex" && a.id === "board") return "Read files; create and change pages; run commands in a read-only sandbox; no file edits";
    if (provider === "cursor" && a.id === "edits" && prefs().cursorHostShell) return CURSOR_HOST_EDITS;
    if (provider === "cursor" && a.id === "edits") return CURSOR_EDITS;
    if (provider === "cursor" && a.id === "auto") return CURSOR_REVIEW;
    if (provider === "codex" && a.id === "edits") return CODEX_EDITS;
    if (provider === "codex" && a.id === "auto") return CODEX_REVIEW;
    if (a.id === "auto" && provider === "pi") return "Workspace edits run automatically; the configured classifier reviews commands and asks when unsure or unavailable. Commands have no OS sandbox.";
    if (a.id === "auto" && provider !== "claude") return "Claude only";
    return a.detail;
  }
  const EXPLORE = new Set(["read", "search", "think"]);
  const SCOPE_KIND = { page: "Page", folder: "Folder", workspace: "Workspace", global: "Global" };
  const SCOPE_CHIP_TITLE = "Page, folder, or workspace this thread belongs to (Ctrl+. next workspace · Ctrl+Shift+. next Scribe access)";
  const LOCAL_SLASH = [
    { name: "clear", description: "New thread with the current page's default chat settings" },
    { name: "here", description: "This thread belongs to the current page" },
    { name: "folder", description: "This thread belongs to the current page's folder" },
    { name: "workspace", description: "Set the workspace folder" },
    { name: "global", description: "Not tied to a page or folder" },
    { name: "plan", description: "Plan this message first, without changing files", hint: "<task>" },
    { name: "web_full", description: "Set Web to Full", web: "on" },
    { name: "web_limited", description: "Set Web to Limited", web: "limited" },
    { name: "web_off", description: "Set Web to Off", web: "off" },
  ];
  const PROVIDER_LABEL = { claude: "Claude", cursor: "Cursor", codex: "Codex", pi: "Native" };
  // The same symbols used by the floating chat orb, drawn as crisp static marks.
  const PROVIDER_MARK = {
    claude: '<path d="M12 3v18M3 12h18M7.5 4.2l9 15.6M4.2 7.5l15.6 9M7.5 19.8l9-15.6M4.2 16.5l15.6-9"/>',
    cursor: '<path d="m12 2 8.7 5v10L12 22l-8.7-5V7L12 2Zm0 10L3.3 7m8.7 5 8.7-5M12 12v10"/>',
    codex: '<path d="m4 6 6 6-6 6m10 0h6"/>',
    pi: '<path d="m4 7 16-.5M9 7 7.5 20M15 7v11l2.5 2"/>',
  };
  function providerIcon(provider) {
    const mark = el("span", `ag-prov p-${provider}`);
    mark.setAttribute("aria-hidden", "true");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("focusable", "false");
    svg.innerHTML = PROVIDER_MARK[provider] || '<circle cx="12" cy="12" r="8"/>';
    mark.append(svg);
    return mark;
  }
  const PROVIDERS = ["cursor", "claude", "codex", "pi"];

  /* ---------- state ---------- */

  /** A page in a window of its own (popout.js) has no sidebar: every chat there is the floating one. */
  const SOLO = Boolean(window.scribePopout?.childId);
  /** A child window that is the agent chat on its own (#505): the full window layout, always open, and no floating chat. */
  const CHAT = SOLO && Boolean(window.scribePopout.chatChild);

  const S = {
    /** Plugin tasks (ctx.task) by the thread that started them: threadId → Map(taskId → task). */
    pluginTasks: new Map(),
    config: { providers: [], prefs: null, models: { claude: [], cursor: [], codex: [], pi: [] } },
    threads: new Map(),
    /** Help threads (#962): the Help panel's, kept out of `threads` and so out of every list. */
    helpThreads: new Set(),
    details: new Map(),
    loading: new Map(),
    commands: new Map(),
    scribeSkills: null,
    current: localStorage.getItem(LS.current) || null,
    sideOpen: !SOLO && localStorage.getItem(LS.side) === "1",
    fullOpen: false,
    dockShown: !CHAT && localStorage.getItem(LS.dock) === "1",
    dockExpanded: false,
    /** Thread the dock uses per page id, when the user picked one. Survives refresh. */
    dockPicks: loadDockPicks(),
    /**
     * Unsent composers of threads no view is showing: { text, mentions, attachments }. The text and
     * chips are saved on the thread too (thread.draft); attached files only live here.
     */
    composers: new Map(),
    /** Thread list filter and Space switch, loaded per space by syncSpaceList. */
    filter: "here",
    spaceOnly: false,
    listSpace: undefined,
    search: "",
    hidePageThreads: localStorage.getItem(LS.hidePage) !== "0",
    /** The floating chat's picker keeps its own Workers switch, starting from the sidebar's. */
    dockHidePageThreads: (localStorage.getItem(LS.dockHidePage) ?? localStorage.getItem(LS.hidePage)) !== "0",
    /** Extra rows revealed per grouping key via "Show 10 more". */
    groupExtra: new Map(),
    /** Grouping keys of the thread list groups the user folded shut. */
    collapsedGroups: new Set(loadCollapsedGroups()),
    lastActiveId: null,
    ready: false,
    /** Forks whose offer to archive the thread they came from was answered or dismissed. */
    forkArchiveSeen: new Set(),
    /** threadId -> BrowserView: { threadId, tabs, control, agentAt, handoff, key, ... }. */
    browsers: new Map(),
    /** Workspace folders that are gone: [{ path, threads, found, dismissed }]. found is where a renamed one went. */
    missing: [],
  };

  async function api(method, path, body) {
    const write = method !== "GET";
    const res = await fetch(`/api/agent${path}`, {
      method,
      headers: write ? { "Content-Type": "application/json" } : {},
      body: write ? JSON.stringify(body ?? {}) : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      throw new Error(data?.error || `${method} ${path} failed (${res.status})`);
    }
    return data;
  }

  function notice(text) {
    // The toast sits on the floating chat. Skip it when that chat is the one in use.
    if (S.dockShown && !S.fullOpen && (dockFocused() || !S.sideOpen)) return;
    app()?.showNotice?.(text);
  }

  let scribeSkillsLoad = null;
  async function loadScribeSkills(refresh = false) {
    if (scribeSkillsLoad) return scribeSkillsLoad;
    if (S.scribeSkills && !refresh) return S.scribeSkills;
    scribeSkillsLoad = api("GET", "/scribe-skills")
      .then((data) => {
        if (Array.isArray(data?.skills)) S.scribeSkills = data.skills.filter((skill) => !skill.removedAt);
        return S.scribeSkills || [];
      })
      .catch(() => S.scribeSkills || [])
      .finally(() => { scribeSkillsLoad = null; });
    return scribeSkillsLoad;
  }

  function effectiveScribeSkills(settings) {
    if (settings.noTools) return [];
    const picks = new Set(settings.skills || []);
    return (S.scribeSkills || []).filter((skill) => !skill.missing && (skill.enabled || picks.has(skill.id))
      && !(skill.builtin && settings.scope?.kind === "workspace"));
  }

  /* ----- moved workspace folders (#338) ----- */

  let missingAt = 0;
  async function loadMissing() {
    missingAt = Date.now();
    try {
      const data = await api("GET", "/workspaces/missing");
      const before = JSON.stringify(S.missing);
      S.missing = data.missing || [];
      if (JSON.stringify(S.missing) !== before) renderLists();
    } catch {
      /* the next check tries again */
    }
  }
  // A folder is usually renamed in another window: look again when this one is used next.
  window.addEventListener("focus", () => {
    if (Date.now() - missingAt > 15000) loadMissing();
  });

  /** The missing folder dir is, or is inside. */
  function missingFor(dir) {
    const key = dirKey(dir);
    return key ? S.missing.find((m) => key === dirKey(m.path) || key.startsWith(`${dirKey(m.path)}/`)) || null : null;
  }

  /** Point every thread and setting of the folder `from` at `to`. */
  async function relocateWorkspace(from, to) {
    let relocated = false;
    try {
      const res = await api("POST", "/workspaces/relocate", { from, to });
      if (res.prefs) S.config.prefs = res.prefs;
      notice([`${R.basename(from)} is now ${R.basename(to)}: ${res.threads === 1 ? "1 thread" : `${res.threads} threads`} updated.`, ...(res.notes || [])].join(" "));
      relocated = true;
    } catch (err) {
      notice(err.message);
    }
    await loadMissing();
    requestRender();
    return relocated;
  }

  /** Ask where a missing folder went, starting at the folder Scribe found or where it used to be. */
  async function locateWorkspace(dir) {
    const entry = missingFor(dir);
    const from = entry?.path || dir;
    const to = await pickWorkspace(entry?.found || from.replace(/[\\/][^\\/]+[\\/]?$/, ""), {
      title: "Where is this folder now?",
      hint: `${from} is gone. Pick the folder it became: its threads, settings and Claude sessions follow.`,
      used: false,
    });
    if (to && await relocateWorkspace(from, to)) return { from, to };
    return null;
  }

  /** Missing-folder rows for the top of a thread list, with automatic or manual relocation. */
  function movedBanners() {
    return S.missing.filter((m) => !m.dismissed).map((m) => {
      const row = el("div", "ag-ws-moved");
      const text = el("span", "ag-ws-moved-text");
      const was = el("b", null, R.basename(m.path));
      was.dataset.tooltip = m.path;
      text.append(was);
      if (m.found) {
        const now = el("b", null, R.basename(m.found));
        now.dataset.tooltip = m.found;
        text.append(" is now ", now);
      } else {
        text.append(" is missing");
      }
      const update = button(m.threads === 1 ? "Update 1 thread" : m.threads ? `Update ${m.threads} threads` : "Update", "ag-btn small primary", () => relocateWorkspace(m.path, m.found), "Threads, settings, worker folders and Claude sessions that used the old path move to the new one");
      const other = button(m.found ? "Other…" : "Locate folder…", "ag-btn small ghost", () => locateWorkspace(m.path));
      const no = button("Ignore", "ag-btn small ghost", async () => {
        await api("POST", "/workspaces/dismiss", { path: m.path }).catch((err) => notice(err.message));
        loadMissing();
      }, "Hide this notice. Its threads keep the old path");
      row.append(text);
      if (m.found) row.append(update);
      row.append(other, no);
      return row;
    });
  }

  /** "working" / "in background" / "done" / "failed" / "stopped" for a task badge. */
  function taskStatusLabel(task) {
    if (task.status === "running") return task.background ? "in background" : "working";
    if (task.status === "error") return "failed";
    return task.status;
  }

  /* ----- attached files ----- */

  /** Same limits as src/agent/attachments.ts, checked here first so a file is refused before it is read. */
  const FILE_LIMITS = { count: 10, image: 8 * 1024 * 1024, file: 20 * 1024 * 1024, total: 50 * 1024 * 1024 };
  const MENTION_LIMIT = 20;

  /** Longest query the picker searches for: past it, the @ was not a mention. */
  const MENTION_QUERY_MAX = 60;

  /**
   * The @ or # token around the caret. Keep in sync with src/agent/mention.ts. query is the typed prefix
   * (spaces allowed, since page titles have them); start/end cover the whole token. floor is where an
   * inline mention ends, so its own text is not read as a new query.
   */
  function mentionAt(value, cursor, prefix = "@", floor = 0) {
    const before = value.slice(floor, cursor);
    const m = (prefix === "#" ? /(^|\s)#((?:[^\s#][^#\n]*)?)$/ : /(^|\s)@((?:[^\s@][^@\n]*)?)$/).exec(before);
    if (!m || m[2].length > MENTION_QUERY_MAX) return null;
    const start = cursor - 1 - m[2].length;
    if (start > 0 && !/\s/.test(value[start - 1])) return null;
    const rest = (prefix === "#" ? /^[^\s#]*/ : /^[^\s@]*/).exec(value.slice(cursor))?.[0] || "";
    return { start, end: cursor + rest.length, query: m[2] };
  }

  /** How well a picker row's name fits the query, for ordering pages and folders together. */
  function mentionScore(name, query) {
    const n = String(name || "").toLowerCase();
    const q = query.trim().toLowerCase();
    if (!q) return 0;
    if (n === q) return 5;
    if (n.startsWith(q)) return 4;
    if (n.split(/[\s/._-]+/).some((w) => w.startsWith(q))) return 3;
    if (n.includes(q)) return 2;
    return q.split(/\s+/).every((w) => n.includes(w)) ? 1 : 0;
  }

  /** The text an inline mention puts in the composer. */
  function mentionToken(chip) {
    return `${chip.kind === "thread" ? "#" : "@"}${chipLabel(chip)}`;
  }

  /** A slash token at the caret, bounded by whitespace so paths stay ordinary text. */
  function slashAt(value, cursor) {
    const match = /(^|\s)\/([\w:.-]*)$/.exec(value.slice(0, cursor));
    if (!match) return null;
    const rest = /^[\w:.-]*/.exec(value.slice(cursor))[0];
    const end = cursor + rest.length;
    if (end < value.length && !/\s/.test(value[end])) return null;
    return { start: cursor - match[2].length - 1, end, query: match[2] };
  }

  function chipKey(chip) {
    if (chip.kind === "thread") return `thread:${chip.id}`;
    if (chip.kind === "page") return `page:${chip.id}`;
    if (chip.kind === "folder") return `folder:${chip.id}`;
    if (chip.kind === "file") return `file:${chip.path}`;
    return null;
  }

  function chipIcon(chip) {
    if (chip.kind === "thread") return "chat";
    if (chip.kind === "page") return "page";
    if (chip.kind === "folder") return "folder";
    if (chip.kind === "selection") return "quote";
    return "read";
  }

  function chipLabel(chip) {
    if (chip.kind === "thread") return chip.title || "Thread";
    if (chip.kind === "page") return chip.title || chip.key || "Page";
    if (chip.kind === "folder") return chip.path || "Folder";
    if (chip.kind === "file") return R.basename(chip.path) || chip.path;
    if (chip.kind === "selection") {
      const text = String(chip.text || "").replace(/\s+/g, " ");
      return text ? `“${text.slice(0, 40)}${text.length > 40 ? "…" : ""}”` : "Selection";
    }
    return chip.kind;
  }

  function chipTitle(chip) {
    if (chip.kind === "thread") return `Read access to this thread: ${chip.title || chip.id}`;
    if (chip.kind === "selection") return chip.text.length > 600 ? `${chip.text.slice(0, 600)}…` : chip.text;
    return chip.path || chip.key || "";
  }

  function sentFileUrl(threadId, fileId) {
    return `/api/agent/threads/${encodeURIComponent(threadId)}/files/${encodeURIComponent(fileId)}`;
  }

  function base64Url(data, mimeType) {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type: mimeType || "application/octet-stream" }));
  }

  /** A file as a chip: a thumbnail for images, an icon and size for the rest. Click previews it. */
  function fileChip(file, onOpen) {
    const isImage = (file.mimeType || "").startsWith("image/");
    // A span, not a button: the composer puts a remove button inside it.
    const chip = el("span", `ag-chip small file${isImage ? " img" : ""}`);
    chip.tabIndex = 0;
    chip.setAttribute("role", "button");
    chip.addEventListener("click", onOpen);
    chip.addEventListener("keydown", (event) => {
      if (event.target !== chip || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      onOpen();
    });
    if (isImage) {
      const thumb = el("img");
      thumb.src = file.url;
      thumb.alt = "";
      thumb.addEventListener("error", () => thumb.replaceWith(icon("image")));
      chip.append(thumb);
    } else {
      chip.append(icon("read"));
    }
    chip.append(el("span", "ag-chip-name", file.name));
    const size = window.scribePreview?.sizeLabel(file.size);
    if (!isImage && size) chip.append(el("span", "ag-chip-size", size));
    return chip;
  }

  function loadCollapsedGroups() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS.collapsed) || "[]");
      return Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : [];
    } catch {
      return [];
    }
  }

  /** The user's own modes (Agent settings, Chat). */
  function customModes() {
    return prefs().customModes || [];
  }

  /** One line on a custom mode (or a thread's copy of one): its highest rung and what it turns off. */
  function customDetail(custom, max) {
    const rung = APPROVALS.find((a) => a.id === max) || APPROVALS[APPROVALS.length - 1];
    const off = MODE_TOOLS.filter((tool) => (custom.off || []).includes(tool.id)).map((tool) => tool.label.toLowerCase());
    return `Up to ${rung.label}${custom.plan ? ", plans first" : ""}${off.length ? `, without: ${off.join(", ")}` : ""}`;
  }

  /** Where a provider cannot follow a mode as written. Same rules as providerNotes in src/agent/customModes.ts. */
  function customModeNotes(off) {
    const has = (id) => off.includes(id);
    const notes = [];
    if (has("edit") && !has("shell")) notes.push("Claude, Cursor and Native: shell commands can still change files.");
    if (has("edit") && has("shell")) notes.push("Codex keeps its shell for reading, in its read-only sandbox.");
    else if (has("edit") || has("shell")) notes.push(`Codex cannot turn off ${has("edit") ? "edits" : "the shell"} alone: it runs in its read-only sandbox.`);
    if (has("subagents")) notes.push("Codex and Native have no subagents to turn off.");
    return notes;
  }

  function prefs() {
    return S.config.prefs || { provider: "cursor", models: {}, efforts: {}, modelParams: {}, modelSettings: {}, mode: "code", approval: "edits", approvals: {}, web: "on", recentWorkspaces: [], scopeWorkspaces: {} };
  }

  /** The effort and params last picked for this model, else its defaults. Same as modelChoice in src/agent/prefs.ts. */
  function modelChoice(provider, model, p = prefs()) {
    const saved = p.modelSettings?.[`${provider}:${model}`];
    if (saved) return { effort: saved.effort ?? null, modelParams: { ...(saved.modelParams || {}) } };
    return { effort: null, modelParams: provider === "cursor" ? { fast: "false" } : {} };
  }

  /** "on" | "limited" | "off". Older threads and prefs, and pages, may pass a boolean. */
  function webMode(value, fallback = "on") {
    if (value === true || value === "on") return "on";
    if (value === false || value === "off") return "off";
    if (value === "limited") return "limited";
    return fallback;
  }

  function providerAvailable(id) {
    return S.config.providers.some((p) => p.id === id && p.available);
  }

  function modelsOf(provider) {
    return S.config.models[provider] || [];
  }

  /** Keep Native models together by source, in the source list's original order. */
  function modelMenuItems(provider, models, row, suffix = "") {
    const header = `${PROVIDER_LABEL[provider]}${suffix}`;
    if (provider !== "pi" || !models.length) return [{ header, provider }, ...models.map(row)];
    const sources = new Map();
    for (const model of models) {
      // Native ids start with the source/provider id; the model itself may contain slashes.
      const source = model.id.split("/")[0];
      if (!sources.has(source)) sources.set(source, { name: model.description || source, models: [] });
      sources.get(source).models.push(model);
    }
    return [...sources].flatMap(([source, group]) => [
      { header, provider, nativeSource: source, sourceName: group.name, suffix },
      ...group.models.map((model) => ({ ...row(model), nativeSource: source })),
    ]);
  }

  function modelInfo(provider, id) {
    return modelsOf(provider).find((m) => m.id === id) || null;
  }

  async function loadConfig() {
    try {
      S.config = await api("GET", "/config");
      window.dispatchEvent(new Event("scribe:workspaces-changed"));
    } catch {
      return;
    }
    loadMissing();
    armUsageTick();
    pageLimitsChanged();
    const models = await Promise.all(PROVIDERS.filter(providerAvailable).map(async (provider) => {
      try { return [provider, await api("GET", `/models?provider=${provider}`)]; }
      catch { return [provider, null]; }
    }));
    for (const [provider, data] of models) {
      if (data?.models?.length) S.config.models[provider] = data.models;
    }
    agentSettings.renderSummarizer();
    await loadScribeSkills(true);
    requestRender();
  }

  async function loadThreads() {
    try {
      const data = await api("GET", "/threads");
      S.helpThreads = new Set(data.threads.filter((t) => t.help).map((t) => t.id));
      S.threads = new Map(data.threads.filter((t) => !t.help).map((t) => [t.id, t]));
      invalidateMessageSearch(); // Reconnects may have missed message events.
    } catch {
      return;
    }
    S.ready = true;
    pruneDockPicks();
    for (const id of [...S.details.keys()]) {
      if (!S.threads.has(id)) S.details.delete(id);
    }
    // A reconnect may have missed events: refresh the details we show.
    const shown = new Set([...views().map((view) => view.threadId).filter(Boolean), ...pageStepWatch.keys(), ...pageTextWatch.keys()]);
    for (const id of shown) S.details.delete(id);
    requestRender();
    for (const id of shown) {
      if (!S.threads.has(id)) continue;
      ensureDetail(id).then(() => {
        for (const view of views()) if (view.threadId === id) view.renderAll();
        if (dock.view.threadId === id) dock.bindFeed(true);
        pageStepsChanged(id);
      });
    }
  }

  async function ensureDetail(id) {
    if (!id) return null;
    if (S.details.has(id)) return S.details.get(id);
    if (S.loading.has(id)) return S.loading.get(id);
    const load = api("GET", `/threads/${encodeURIComponent(id)}`)
      .then((data) => {
        const detail = { items: data.items, byId: new Map(data.items.map((it) => [it.id, it])), turns: new Map(data.turns.map((t) => [t.id, t])) };
        S.details.set(id, detail);
        S.threads.set(id, data.thread);
        noteWindows(data.thread.provider, data.turns);
        return detail;
      })
      .catch(() => null)
      .finally(() => S.loading.delete(id));
    S.loading.set(id, load);
    return load;
  }

  /* ---------- events ---------- */

  let startupData = null;
  // Boot and the first socket open share one load. Later connections refresh missed data.
  function loadStartupData() {
    return startupData ||= Promise.all([loadConfig(), loadThreads(), loadBrowsers()]);
  }

  window.addEventListener("scribe:agent-event", (event) => onEvent(event.detail));
  // A plugin task changed: the chat that started it shows its progress above the input.
  window.addEventListener("scribe:plugin-task", (event) => {
    const task = event.detail;
    if (!task?.thread) return;
    const list = S.pluginTasks.get(task.thread) || new Map();
    S.pluginTasks.set(task.thread, list);
    list.set(task.id, task);
    for (const view of views()) if (view.threadId === task.thread) view.renderTaskDock();
  });
  const taskLoads = new Set();
  /** Loads a thread's tasks once, for ones that started before this window connected. */
  function loadPluginTasks(threadId) {
    if (taskLoads.has(threadId)) return;
    taskLoads.add(threadId);
    fetch(`/api/plugins/_tasks?thread=${encodeURIComponent(threadId)}`).then((res) => res.ok ? res.json() : { tasks: [] }).then(({ tasks }) => {
      const list = S.pluginTasks.get(threadId) || new Map();
      for (const task of tasks || []) if (!list.has(task.id) || list.get(task.id).updatedAt < task.updatedAt) list.set(task.id, task);
      S.pluginTasks.set(threadId, list);
      for (const view of views()) if (view.threadId === threadId) view.renderTaskDock();
    }).catch(() => taskLoads.delete(threadId));
  }
  const TASK_STALE_MS = 5 * 60_000;
  // Stale marks appear without an event.
  setInterval(() => { for (const view of views()) if (view.taskDockKey) view.renderTaskDock(); }, 30_000);
  // The working-thread look (Settings > Working threads), motion and synced appearance all change how rows show.
  for (const name of ["scribe:working-fx", "scribe:ui-fx", "scribe:appearance"]) {
    window.addEventListener(name, () => {
      renderWorkingFxSetting();
      renderLists();
    });
  }
  window.addEventListener("scribe:connection", (event) => {
    if (event.detail?.connected) {
      loadStartupData();
    } else startupData = null;
  });
  window.addEventListener("scribe:render", () => {
    const active = app()?.activeTab?.()?.id || null;
    // The list's group order also follows the split panes and the peek (#855).
    const shown = (app()?.shownIds?.() || []).join(",");
    if (active === S.lastActiveId && shown !== S.lastShownIds) {
      S.lastShownIds = shown;
      renderLists();
    }
    if (active !== S.lastActiveId) {
      S.lastActiveId = active;
      S.lastShownIds = shown;
      dock.syncThread();
      renderLists();
      for (const view of views()) {
        view.renderContext();
        // The presets name the page in front.
        if (!view.thread() && view.transcript?.querySelector(".ag-presets")) view.renderTranscript();
      }
    }
  });

  function onEvent(msg) {
    if (help.owns(msg)) return;
    // Search includes unloaded threads too; handle changes before detail-cache early returns.
    if (msg.type === "agent_item") {
      const prev = S.details.get(msg.item.threadId)?.byId.get(msg.item.id);
      if (!prev || searchableMessageText(prev) !== searchableMessageText(msg.item) || prev.seq !== msg.item.seq) invalidateMessageSearch();
    } else if (msg.type === "agent_delta") {
      const item = S.details.get(msg.threadId)?.byId.get(msg.itemId);
      if (msg.append && (!item || searchableMessageText(item) !== null)) invalidateMessageSearch();
    } else if (msg.type === "agent_item_deleted" || msg.type === "agent_thread_deleted") {
      invalidateMessageSearch();
    }
    switch (msg.type) {
      case "agent_thread": {
        const prev = S.threads.get(msg.thread.id);
        const saving = draftWrites.get(msg.thread.id);
        if (saving) msg.thread.draft = saving.draft;
        S.threads.set(msg.thread.id, msg.thread);
        for (const view of views()) {
          if (view.threadId === msg.thread.id) view.onThread(msg.thread, prev);
          else if (msg.thread.helperOf && view.threadId === msg.thread.helperOf) view.onHelper(msg.thread);
        }
        if (dockFollowsThread(msg.thread, prev)) dock.syncThread();
        renderLists();
        renderBadge();
        pageThreadChanged(msg.thread, prev);
        if (prev?.status !== msg.thread.status) pageStepsChanged(msg.thread.id);
        return;
      }
      case "agent_thread_deleted": {
        S.threads.delete(msg.id);
        S.details.delete(msg.id);
        S.composers.delete(msg.id);
        for (const view of views()) {
          if (view.threadId === msg.id) view.setThread(null);
          else if (view.helpersBusy) view.renderHelperDock();
        }
        if (S.current === msg.id) setCurrent(null);
        forgetDockThread(msg.id);
        clearTimeout(pageStepWatch.get(msg.id));
        pageStepWatch.delete(msg.id);
        clearTimeout(pageTextWatch.get(msg.id)?.timer);
        pageTextWatch.delete(msg.id);
        renderLists();
        renderBadge();
        return;
      }
      case "agent_item": {
        if (msg.item.kind === "component") window.ScribeComponents?.update(msg.item);
        const detail = S.details.get(msg.item.threadId);
        if (!detail) return;
        const prev = detail.byId.get(msg.item.id);
        if (prev) {
          const moved = prev.seq !== msg.item.seq;
          Object.assign(prev, msg.item);
          for (const key of Object.keys(prev)) {
            if (!(key in msg.item)) delete prev[key];
          }
          // A steered message moves to the point in the turn where the agent read it.
          if (moved) detail.items.sort((a, b) => a.seq - b.seq);
        } else {
          detail.items.push(msg.item);
          detail.byId.set(msg.item.id, msg.item);
          detail.items.sort((a, b) => a.seq - b.seq);
        }
        for (const view of views()) {
          if (view.threadId === msg.item.threadId) view.onItem(detail.byId.get(msg.item.id), !prev);
        }
        dock.onItem(msg.item);
        pageStepsChanged(msg.item.threadId);
        return;
      }
      case "agent_page_show": {
        // A chat Scribe started for a page (a Kanban worker's card), set to show: only where that page is in front.
        if (app()?.activeTab?.()?.id === msg.pageId) showPageThread(msg.threadId, msg.where);
        return;
      }
      case "agent_memories": {
        // A save here, or memories synced from a paired device (#978): lists already loaded reload.
        if (window.scribeMemories?.store.list) void window.scribeMemories.store.load();
        return;
      }
      case "agent_spend": {
        S.config.spend = msg.spend || {};
        pageLimitsChanged();
        for (const view of views()) view.renderComposerBar();
        return;
      }
      case "agent_limits": {
        S.config.limits = msg.limits || {};
        pageLimitsChanged();
        for (const view of views()) view.renderComposerBar();
        agentSettings.renderUsage();
        agentSettings.renderStatus();
        armUsageTick();
        return;
      }
      case "agent_item_deleted": {
        const detail = S.details.get(msg.threadId);
        const item = detail?.byId.get(msg.id);
        if (!item) return;
        detail.byId.delete(msg.id);
        detail.items.splice(detail.items.indexOf(item), 1);
        for (const view of views()) {
          if (view.threadId === msg.threadId) view.onItem(item, false);
        }
        return;
      }
      case "agent_delta": {
        const detail = S.details.get(msg.threadId);
        const item = detail?.byId.get(msg.itemId);
        if (!item) return;
        item.text = (item.text || "") + msg.append;
        for (const view of views()) {
          if (view.threadId === msg.threadId) view.onDelta(item);
        }
        dock.onDelta(item);
        pageStepsChanged(msg.threadId);
        return;
      }
      case "agent_intent": {
        // A hook's signal (hooks.ts): for whatever part of the shell acts on that kind of intent.
        const { type: _type, ...intent } = msg;
        window.dispatchEvent(new CustomEvent("scribe:agent-intent", { detail: intent }));
        dock.onIntent(intent);
        return;
      }
      case "agent_browser": {
        if (msg.view) S.browsers.set(msg.threadId, msg.view);
        else S.browsers.delete(msg.threadId);
        scheduleBrowserGlow();
        for (const view of views()) {
          if (view.threadId === msg.threadId) view.renderHeader();
        }
        return;
      }
      case "agent_turn_deleted": {
        const detail = S.details.get(msg.threadId);
        if (!detail) return;
        detail.turns.delete(msg.id);
        for (const view of views()) {
          if (view.threadId === msg.threadId) view.onTurn({ id: msg.id, threadId: msg.threadId, status: "deleted" });
        }
        return;
      }
      case "agent_turn": {
        const detail = S.details.get(msg.turn.threadId);
        if (!detail) return;
        detail.turns.set(msg.turn.id, msg.turn);
        for (const view of views()) {
          if (view.threadId === msg.turn.threadId) view.onTurn(msg.turn);
        }
        dock.onTurn(msg.turn);
        pageStepsChanged(msg.turn.threadId);
        return;
      }
      default:
        return;
    }
  }

  /* ---------- scope helpers ---------- */

  function activeTab() {
    return app()?.activeTab?.() || null;
  }

  function folderPath(folderId) {
    if (!folderId) return null;
    const folders = app()?.folders?.() || [];
    const byId = new Map(folders.map((f) => [f.id, f]));
    const parts = [];
    let cur = byId.get(folderId);
    let guard = 0;
    while (cur && guard++ < 50) {
      parts.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    return parts.length ? parts.join("/") : null;
  }

  function scopeLabel(scope) {
    if (!scope || scope.kind === "global") return { icon: "globe", text: "Global" };
    if (scope.kind === "page") {
      const tab = app()?.findAnyTab?.(scope.ref);
      return { icon: "page", text: tab ? tab.title : "Missing page" };
    }
    if (scope.kind === "folder") return { icon: "folder", text: folderPath(scope.ref) || "Missing folder" };
    // No Scribe scope: the thread is only tied to its workspace, if any.
    if (!scope.ref) return { icon: "close", text: "No scope" };
    return { icon: "box", text: R.basename(scope.ref) || scope.ref };
  }

  /**
   * Scribe access, then the workspace folder when that is a separate pick (not already the scope).
   * With both, the Scribe part sits in .ag-scope-main so a tight spot (the dock) can drop it and keep the workspace.
   */
  function fillScopeDisplay(node, scope, cwd) {
    const sc = scopeLabel(scope);
    const dir = cwd || (scope?.kind === "workspace" ? scope.ref : null);
    if (!dir || scope?.kind === "workspace") {
      node.replaceChildren(icon(sc.icon), el("span", null, sc.text));
      return;
    }
    const main = el("span", "ag-scope-main");
    main.append(icon(sc.icon), el("span", "ag-scope-text", sc.text));
    // Each part on its own, so the setting wheel can sit over just the one being cycled.
    const ws = el("span", "ag-scope-dir");
    ws.append(icon("box"), el("span", null, R.basename(dir) || dir));
    node.replaceChildren(main, el("span", "ag-scope-sep", "·"), ws);
  }

  function dirKey(dir) {
    return String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }

  /**
   * The transcript group an item renders in: its turn, or the queued group pinned to the end. A note
   * outside any turn (a worktree merge) is its own group where it happened, so it does not stay
   * pinned under every later turn.
   */
  function itemGroupKey(item) {
    if (item.turnId) return item.turnId;
    if (item.dropped) return `dropped:${item.id}`;
    return item.kind === "user" ? "pending" : `note:${item.id}`;
  }

  /** The thread's worktree while it is open. */
  function openWorktree(t) {
    return t?.worktree && !t.worktree.closed ? t.worktree : null;
  }

  /** The folder a thread works on in the main checkout, also while it runs in a worktree. */
  function homeDir(t) {
    return openWorktree(t)?.home || t?.cwd || null;
  }

  /** Keep in step with src/agent/pageChat.ts. Last AI reply older than this: opening the floating chat on a page starts a new thread. */
  const PAGE_CHAT_STALE_MS = 2 * 60 * 60 * 1000;

  /** Workspace for a new thread on this page: the page's own (from the thread that made it, or set by the user). */
  function pageWorkspace(pageId) {
    return (pageId && app()?.findAnyTab?.(pageId)?.workspace) || null;
  }

  function pageThreadIsStale(t, now) {
    if (!t || t.status === "running" || t.status === "waiting") return false;
    if (!t.finishedAt) return false;
    return t.finishedAt < now - PAGE_CHAT_STALE_MS;
  }

  /**
   * Which thread the floating chat should show on this page, or null to start a new one. `pick` is
   * the user's choice there ({ id, at }; id null for a new thread they started), fresh for two hours from `at`.
   */
  function pageDockThreadId(tabId, pick, now) {
    if (pick && pick.id === null) return null;
    const picked = pick?.id ? S.threads.get(pick.id) : null;
    if (picked && !picked.archived) {
      const last = Math.max(picked.finishedAt || 0, pick.at || 0);
      return pageThreadIsStale({ status: picked.status, finishedAt: last || undefined }, now) ? null : picked.id;
    }
    if (!tabId) return null;
    const t = [...S.threads.values()].filter((x) => !x.archived && !x.temporary && x.scope.kind === "page" && x.scope.ref === tabId).sort((a, b) => b.activityAt - a.activityAt)[0];
    return t && !pageThreadIsStale(t, now) ? t.id : null;
  }

  function deletePrompt(t) {
    const wt = openWorktree(t);
    const extra = wt ? ` Its worktree folder is removed too; the work stays on branch ${wt.branch}, with uncommitted changes committed there first.` : "";
    return `Delete “${t.title}”? This removes its transcript from Scribe.${extra}`;
  }

  function archiveThread(t) {
    api("PATCH", `/threads/${t.id}`, { archived: !t.archived }).catch((e) => notice(e.message));
  }

  /** A new thread that goes on from this one; `open` shows it. */
  async function forkThread(t, open, patch = {}) {
    try {
      const { thread } = await api("POST", `/threads/${encodeURIComponent(t.id)}/fork`, patch);
      S.threads.set(thread.id, thread);
      S.details.set(thread.id, { items: [], byId: new Map(), turns: new Map() });
      open(thread.id);
    } catch (err) {
      notice(err.message);
    }
  }

  async function deleteThread(t) {
    if (!(await app().confirm(deletePrompt(t)))) return;
    await api("DELETE", `/threads/${t.id}`).catch((e) => notice(e.message));
  }

  /** A thread whose composer has something unsent in it, here or saved on the thread. */
  function hasDraft(t) {
    return Boolean(t.draft || S.composers.has(t.id));
  }

  /**
   * Save an unsent composer's text and chips on its thread, so the list can mark it and a reload
   * keeps it. A draft thread that was emptied again goes away.
   */
  const draftWrites = new Map();

  function syncThreadDraft(t, content) {
    const draft = content ? { text: content.text, context: content.mentions || [] } : null;
    const was = t.draft ? JSON.stringify({ text: t.draft.text, context: t.draft.context || [] }) : null;
    if (was === (draft && JSON.stringify(draft))) return;
    const unsentOnly = Boolean(t.draft) && !draft && t.stats.turns === 0 && !t.queued && t.status === "idle";
    // Recent counts the draft from this edit (the server stamps its own copy); emptying it takes that back.
    t.draft = draft && { ...draft, at: Date.now() };
    // Coalesce edits that overtake a request, and keep the final delete after any earlier save.
    let write = draftWrites.get(t.id);
    if (!write) {
      write = { pending: null, promise: null };
      draftWrites.set(t.id, write);
      write.promise = Promise.resolve().then(async () => {
        while (write.pending) {
          const next = write.pending;
          write.pending = null;
          await api(next.remove ? "DELETE" : "PATCH", `/threads/${encodeURIComponent(t.id)}`, next.remove ? undefined : { draft: next.draft }).catch(() => undefined);
        }
        draftWrites.delete(t.id);
      });
    }
    write.pending = { draft, remove: unsentOnly };
    write.draft = draft;
    renderLists();
  }

  /** Keep a new unsent thread. Its files stay in this window. */
  async function saveDraftThread(s, content, tab) {
    try {
      const { thread } = await api("POST", "/threads", {
        provider: s.provider,
        model: s.model,
        effort: s.effort,
        modelParams: s.modelParams,
        mode: s.mode,
        customMode: s.custom?.id ?? null,
        approval: s.approval,
        web: s.web,
        skills: s.skills || [],
        cwd: s.cwd,
        useWorktree: Boolean(s.useWorktree),
        scope: s.scope,
        draft: { text: content.text, context: content.mentions },
        remember: false,
      });
      S.threads.set(thread.id, thread);
      S.composers.set(thread.id, content);
      // The floating chat comes back to it on that page, unless it has moved on to another thread there.
      if (tab && !S.dockPicks.get(tab)?.id && !(dock.view.draft && dock.view.draftTab === tab)) setDockPick(tab, thread.id);
      renderLists();
      return thread;
    } catch (err) {
      notice(`Could not keep the unsent thread: ${err.message}`);
    }
  }

  /** Last used folders, with `prefer` first when it is not already among them. */
  function recentWorkspaceDirs(prefer, limit = 3) {
    const out = [];
    const seen = new Set();
    const add = (dir) => {
      if (!dir) return;
      const key = dirKey(dir);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(dir);
    };
    add(prefer);
    const hidden = hiddenWorkspaceKeys();
    for (const dir of prefs().recentWorkspaces || []) if (!hidden.has(dirKey(dir))) add(dir);
    return out.slice(0, limit);
  }

  /**
   * Disk folder a thread belongs to: the one it works in (the main checkout's, for a worktree), else
   * its workspace scope. Keep in step with threadFolder in src/agent/host.ts.
   */
  function workspaceDir(t) {
    return homeDir(t) || (t.scope?.kind === "workspace" ? t.scope.ref : null) || null;
  }

  /** Workspace folders the user hid (the group's menu in the thread list), by dirKey. */
  function hiddenWorkspaceKeys() {
    return new Set((prefs().hiddenWorkspaces || []).map(dirKey));
  }

  /**
   * A thread its hidden workspace takes out of the lists. A page's or folder's own threads stay with
   * that page or folder; only the Workspaces list drops them.
   */
  function inHiddenWorkspace(t, hidden = hiddenWorkspaceKeys(), every = false) {
    if (!hidden.size || !(every || t.scope.kind === "global" || t.scope.kind === "workspace")) return false;
    const dir = workspaceDir(t);
    return Boolean(dir) && hidden.has(dirKey(dir));
  }

  /** Threads of a workspace folder, archived ones and helpers included. */
  function workspaceThreads(dir) {
    const key = dirKey(dir);
    return [...S.threads.values()].filter((t) => {
      const own = workspaceDir(t);
      return Boolean(own) && dirKey(own) === key;
    });
  }

  async function setWorkspaceHidden(dir, hidden) {
    try {
      const data = await api("POST", "/workspaces/hide", { path: dir, hidden });
      S.config.prefs = data.prefs;
      window.dispatchEvent(new Event("scribe:workspaces-changed"));
      renderLists();
      if (hidden) notice(`Hid ${R.basename(dir) || dir}. It is listed under Archived, and a search still finds its threads.`);
    } catch (err) {
      notice(err.message);
    }
  }

  async function deleteWorkspace(dir) {
    const threads = workspaceThreads(dir);
    const n = threads.length;
    const running = threads.filter((t) => t.status !== "idle").length;
    const worktrees = threads.some((t) => openWorktree(t));
    const parts = [
      `Delete the workspace “${R.basename(dir) || dir}” from Scribe?`,
      n ? `${n === 1 ? "Its thread is" : `Its ${n} threads are`} deleted for good, with ${n === 1 ? "its transcript" : "their transcripts"}.` : "It has no threads left.",
      running ? `${running === 1 ? "1 of them is" : `${running} of them are`} still working and will be stopped.` : "",
      worktrees ? "Their worktree folders are removed; the work stays on their branches." : "",
      "Token, cost and usage numbers are kept for statistics. The folder on disk is not touched.",
    ];
    if (!(await app().confirm(parts.filter(Boolean).join(" "), "Delete workspace"))) return;
    try {
      const data = await api("POST", "/workspaces/delete", { path: dir });
      S.config.prefs = data.prefs;
      renderLists();
    } catch (err) {
      notice(err.message);
    }
  }

  /** Workspace actions, from the ⋯ button next to it. */
  function workspaceMenu(anchor, dir) {
    const hidden = hiddenWorkspaceKeys().has(dirKey(dir));
    openMenu(anchor, [
      { header: R.basename(dir) || dir },
      { label: "Show stale worktrees", run: () => staleWorktrees.open(dir) },
      hidden
        ? { label: "Show workspace", detail: "Back in the thread list and the workspace menus", run: () => setWorkspaceHidden(dir, false) }
        : { label: "Hide workspace", detail: "Out of the thread list and the workspace menus. A search still finds its threads.", run: () => setWorkspaceHidden(dir, true) },
      { separator: true },
      { label: "Delete workspace…", detail: "Deletes all its threads for good", danger: true, run: () => deleteWorkspace(dir) },
    ], { width: 280 });
  }

  /** Unique disk folders that existing (non-archived) threads are attached to. Hidden workspaces are left out. */
  function threadWorkspaces() {
    const byKey = new Map();
    const hidden = hiddenWorkspaceKeys();
    for (const t of S.threads.values()) {
      if (t.archived) continue;
      const dir = workspaceDir(t);
      if (!dir || hidden.has(dirKey(dir))) continue;
      const key = dirKey(dir);
      const cur = byKey.get(key);
      if (cur) cur.n++;
      else byKey.set(key, { path: dir, n: 1 });
    }
    return [...byKey.values()].sort((a, b) => b.n - a.n || a.path.localeCompare(b.path));
  }

  /** What the presets in an empty chat set (Agent settings turns them off). */
  const PAGE_PRESET = { mode: "board", approval: "board", web: "on" };
  const WORKSPACE_PRESET = { mode: "code", approval: "auto", web: "limited", useWorktree: false };

  /** Workspaces offered as presets: last used first, then the other folders threads are attached to. */
  function presetWorkspaces() {
    const byKey = new Map();
    const hidden = hiddenWorkspaceKeys();
    for (const dir of [...(prefs().recentWorkspaces || []), ...threadWorkspaces().map((w) => w.path)]) {
      if (dir && !hidden.has(dirKey(dir)) && !byKey.has(dirKey(dir))) byKey.set(dirKey(dir), dir);
    }
    return [...byKey.values()].slice(0, 6);
  }

  function sameScope(a, b) {
    return a && b && a.kind === b.kind && (a.ref || null) === (b.ref || null);
  }

  /** The dock should stay on this chat after it moved onto the page now in front. */
  function dockFollowsThread(thread, prev) {
    if (thread.draft) return false;
    if (!prev && dock.draftMatches(thread)) return true;
    const tab = activeTab();
    if (!tab || thread.archived) return false;
    if (thread.scope.kind !== "page" || thread.scope.ref !== tab.id) return false;
    const wasHere = prev && prev.scope.kind === "page" && prev.scope.ref === tab.id;
    if (wasHere) return false;
    return dock.view.threadId === thread.id || dock.draftMatches(thread) || !dock.view.threadId;
  }

  /**
   * The Here group a thread falls in, or null when it is not relevant to what the user is looking at:
   * this page (its threads and the one that made it), its folders, the page's workspace, and global.
   * A thread shows once, in the first of those that fits.
   */
  function hereGroup(thread, tab = activeTab()) {
    const scope = thread.scope;
    if (tab && ((scope.kind === "page" && scope.ref === tab.id) || thread.id === tab.provenance?.created?.thread)) return `page:${tab.id}`;
    if (tab && scope.kind === "folder") {
      const folders = app()?.folders?.() || [];
      const byId = new Map(folders.map((f) => [f.id, f]));
      let cur = tab.folderId ? byId.get(tab.folderId) : null;
      while (cur) {
        if (cur.id === scope.ref) return `folder:${scope.ref}`;
        cur = cur.parentId ? byId.get(cur.parentId) : null;
      }
    }
    const dir = tab?.workspace ? workspaceDir(thread) : null;
    if (dir && dirKey(dir) === dirKey(tab.workspace)) return `ws:${dirKey(dir)}`;
    return scope.kind === "global" ? "global" : null;
  }

  function hereMatch(thread) {
    return hereGroup(thread) !== null;
  }

  function threadRank(t) {
    return (t.pinned ? 1e15 : 0) + t.activityAt;
  }

  /** When a thread last moved in the list: Archived takes its archive time when that is newer (#1096). */
  function listTime(t) {
    // Archived before archivedAt was kept: its last update is usually the archiving.
    return S.filter === "archived" && t.archived ? Math.max(t.archivedAt || t.updatedAt || 0, t.activityAt) : t.activityAt;
  }

  /** Title, scope label, and workspace path — same haystack the thread list search uses. */
  function threadSearchHaystack(t) {
    return `${t.title} ${scopeLabel(t.scope).text} ${workspaceDir(t) || ""}`.toLowerCase();
  }

  /** Keep in sync with src/agent/threadSearch.ts */
  const QUERY_STOPWORDS = new Set(["a", "an", "the", "my", "me", "your", "our", "page", "pages", "tab", "tabs", "board", "html", "list", "lists", "updated", "update", "please", "show"]);
  function searchWords(q) {
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    const useful = words.filter((word) => !QUERY_STOPWORDS.has(word));
    return [...new Set(useful.length ? useful : words)].slice(0, 10);
  }

  /** What the daemon found in threads' messages, by query. The list itself only knows titles. */
  const messageSearch = { cache: new Map(), last: new Map(), timer: 0, cancel: null, generation: 0, refreshTimer: 0 };

  /** Match the searchable-text exclusions in src/agent/db.ts. */
  function searchableMessageText(item) {
    return (item.kind === "user" || item.kind === "text") && !item.dropped && item.parentToolId == null ? item.text ?? "" : null;
  }

  function cancelMessageSearch() {
    ++messageSearch.generation;
    clearTimeout(messageSearch.timer);
    messageSearch.cancel?.();
    messageSearch.cancel = null;
  }

  function invalidateMessageSearch() {
    cancelMessageSearch();
    // Mark the hits stale rather than dropping them: the list keeps showing them until the
    // refreshed search replaces them, so content matches don't blink out as a thread streams (#835).
    for (const entry of messageSearch.cache.values()) entry.at = 0;
    // Coalesce streaming changes; refresh visible searches after the burst settles.
    clearTimeout(messageSearch.refreshTimer);
    messageSearch.refreshTimer = setTimeout(() => {
      renderLists();
      if (S.search) void searchMessages(S.search).then((fresh) => fresh && renderLists());
      window.dispatchEvent(new CustomEvent("scribe:thread-search-invalidated"));
    }, 180);
  }

  /** Ask the daemon which threads' messages mention the words. Resolves true when there are new hits to show. */
  function searchMessages(q) {
    const key = searchWords(q).join(" ");
    cancelMessageSearch();
    const generation = messageSearch.generation;
    const had = messageSearch.cache.get(key);
    if (!key) return Promise.resolve(false);
    if (had && Date.now() - had.at < 30_000) {
      messageSearch.last = had.hits;
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      messageSearch.cancel = () => resolve(false);
      messageSearch.timer = setTimeout(async () => {
        try {
          const data = await api("GET", `/thread-search?q=${encodeURIComponent(key)}`);
          if (generation !== messageSearch.generation) return resolve(false);
          const hits = new Map((data.hits || []).map((hit) => [hit.id, hit]));
          messageSearch.cache.delete(key);
          messageSearch.cache.set(key, { at: Date.now(), hits });
          if (messageSearch.cache.size > 8) messageSearch.cache.delete(messageSearch.cache.keys().next().value);
          messageSearch.last = hits;
          messageSearch.cancel = null;
          resolve(true);
        } catch {
          if (generation === messageSearch.generation) messageSearch.cancel = null;
          resolve(false);
        }
      }, 180);
    });
  }

  let preparedThreadQuery = null;
  function threadQuery(q) {
    if (preparedThreadQuery?.q !== q) {
      const words = searchWords(q);
      preparedThreadQuery = { q, words, phrase: words.join(" "), sequence: words.join("") };
    }
    return { ...preparedThreadQuery, hits: messageSearch.cache.get(preparedThreadQuery.phrase)?.hits || messageSearch.last };
  }

  function titleSequence(title, sequence) {
    if (!sequence || sequence.length > title.length) return false;
    let at = 0;
    for (const ch of title) {
      if (ch === sequence[at] && ++at === sequence.length) return true;
    }
    return false;
  }

  /** Title matches outrank scope/message matches; pinning and recency only break ties. */
  function threadMatch(t, query) {
    const { words, phrase, sequence, hits } = query;
    if (!words.length) return { score: 0, snippet: "" };
    const title = t.title.toLowerCase();
    const inTitle = words.filter((word) => title.includes(word)).length;
    if (inTitle === words.length) return { score: title === phrase ? 100 : 80, snippet: "" };
    if (titleSequence(title, sequence)) return { score: 55, snippet: "" };
    const hay = threadSearchHaystack(t);
    const hit = hits.get(t.id);
    if (!words.every((word) => hay.includes(word) || hit?.words.includes(word))) return null;
    const inMetadata = words.every((word) => hay.includes(word));
    return { score: (inMetadata ? 25 : 10) + 20 * inTitle / words.length, snippet: !inMetadata && hit ? hit.snippet : "" };
  }

  /**
   * How the thread list orders search results (#1096): by match, by match with recent activity mixed in, or by
   * activity with title and scope matches before message-only ones.
   */
  const SEARCH_RANKS = [
    { id: "match", label: "Best match", tip: "Title matches first, then scope and message matches; activity only breaks ties" },
    { id: "mixed", label: "Match + recent", tip: "Match strength with a bonus for recent activity that halves every three days" },
    { id: "recent", label: "Most recent", tip: "Latest activity first: title and scope matches, then threads that match only in their messages" },
  ];
  function searchRank() {
    const id = localStorage.getItem(LS.searchRank);
    return SEARCH_RANKS.some((r) => r.id === id) ? id : "match";
  }
  /** Whether a thread list search finds helper threads too; off by default. */
  function searchHelpers() {
    return localStorage.getItem(LS.searchHelpers) === "1";
  }
  const SEARCH_RECENT_HALF_MS = 3 * 24 * 60 * 60 * 1000;

  /** Prepare once and score each thread once, outside the sort comparator. */
  function rankedThreads(threads, q, mode = "match") {
    const query = threadQuery(q);
    const now = Date.now();
    const rows = threads.map((thread) => ({ thread, match: threadMatch(thread, query) })).filter((row) => row.match);
    if (mode === "recent") {
      // Message-only matches (score under 25) after the rest, so a stray word in an old chat does not lead.
      const tier = (row) => (row.match.score >= 25 ? 0 : 1);
      return rows.sort((a, b) => tier(a) - tier(b) || b.thread.activityAt - a.thread.activityAt);
    }
    if (mode === "mixed") {
      for (const row of rows) row.weight = row.match.score + 40 * 0.5 ** (Math.max(0, now - row.thread.activityAt) / SEARCH_RECENT_HALF_MS);
      return rows.sort((a, b) => b.weight - a.weight || threadRank(b.thread) - threadRank(a.thread));
    }
    return rows.sort((a, b) => b.match.score - a.match.score || threadRank(b.thread) - threadRank(a.thread));
  }

  /** The message text that made a search find a thread; "" when its title or metadata matches. */
  function threadMatchSnippet(t, q) {
    return threadMatch(t, threadQuery(q))?.snippet || "";
  }

  /** Keep in sync with src/agent/threadList.ts */
  const LIST_PAGE = 10;
  const LIST_RECENT_MS = 7 * 24 * 60 * 60 * 1000;

  function windowGroup(threads, { extra = 0, now, currentId, searching, hidePage }) {
    const hide = Boolean(hidePage) && !searching;
    const activeWorker = (t) => t.fromPage && (t.status === "running" || t.status === "waiting");
    const pool = hide ? threads.filter((t) => !t.fromPage || activeWorker(t) || t.pinned || t.id === currentId) : threads;
    if (searching) return { visible: pool, hidden: 0 };
    const keep = new Set();
    for (const t of pool) {
      if (activeWorker(t) || t.pinned || t.id === currentId) keep.add(t.id);
    }
    const recent = [];
    const older = [];
    for (const t of pool) {
      if (now - threadWhenMs(t) <= LIST_RECENT_MS) recent.push(t);
      else older.push(t);
    }
    const base = recent.slice(0, LIST_PAGE);
    const seen = new Set(base.map((t) => t.id));
    const rest = [];
    for (const t of [...recent, ...older]) {
      if (!seen.has(t.id)) rest.push(t);
    }
    for (const t of [...base, ...rest.slice(0, extra)]) keep.add(t.id);
    const visible = pool.filter((t) => keep.has(t.id));
    return { visible, hidden: pool.length - visible.length };
  }

  function setCurrent(id) {
    S.current = id;
    if (id) localStorage.setItem(LS.current, id);
    else localStorage.removeItem(LS.current);
  }

  /** Per page: the floating chat's thread the user chose there, { id, at }, with id null for a new thread. */
  function loadDockPicks() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS.dockPicks) || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Map();
      const out = new Map();
      for (const [tabId, v] of Object.entries(parsed)) {
        // Older saves kept only the thread id.
        if (typeof v === "string" && v) out.set(tabId, { id: v, at: 0 });
        else if (v && typeof v === "object" && (v.id === null || typeof v.id === "string")) out.set(tabId, { id: v.id || null, at: Number(v.at) || 0 });
      }
      return out;
    } catch {
      return new Map();
    }
  }

  function saveDockPicks() {
    localStorage.setItem(LS.dockPicks, JSON.stringify(Object.fromEntries(S.dockPicks)));
  }

  /** The user chose this thread (null: a new thread) in the floating chat on this page; it stays for two hours from now. */
  function setDockPick(tabId, threadId) {
    if (!tabId || threadId === undefined || threadId === "") return;
    S.dockPicks.set(tabId, { id: threadId, at: Date.now() });
    saveDockPicks();
  }

  function forgetDockThread(threadId) {
    let changed = false;
    for (const [tabId, pick] of [...S.dockPicks]) {
      if (pick.id === threadId) {
        S.dockPicks.delete(tabId);
        changed = true;
      }
    }
    if (changed) saveDockPicks();
  }

  function pruneDockPicks() {
    let changed = false;
    for (const [tabId, pick] of [...S.dockPicks]) {
      if (pick.id && !S.threads.has(pick.id)) {
        S.dockPicks.delete(tabId);
        changed = true;
      }
    }
    if (changed) saveDockPicks();
  }

  /* ---------- generic popover menu ---------- */

  let openMenuEl = null;
  let openMenuAnchor = null;
  let openMenuOnClose = null;

  function closeMenu() {
    if (openMenuEl) {
      const onClose = openMenuOnClose;
      openMenuEl.remove();
      openMenuEl = null;
      openMenuAnchor = null;
      openMenuOnClose = null;
      document.removeEventListener("mousedown", onMenuOutside, true);
      onClose?.();
    }
  }

  function onMenuOutside(event) {
    if (!openMenuEl || openMenuEl.contains(event.target)) return;
    // A left press on the menu's own button is left to its click, which toggles the menu shut.
    // Point anchors (a right-click spot) are plain objects without contains().
    if (event.button === 0 && openMenuAnchor?.contains?.(event.target)) return;
    if (event.button === 0 && !openMenuAnchor?.isConnected && openMenuAnchor?.className && event.target.closest?.("button")?.className === openMenuAnchor.className) return;
    closeMenu();
  }
  // Clicks inside a page iframe never reach this document; they do take focus, so blur closes the menu
  // and collapses the floating chat's expanded conversation.
  window.addEventListener("blur", () => {
    closeMenu();
    for (const view of views()) {
      if (view.hidePicker) view.hidePicker();
      else if (view.slash) view.slash.hidden = true;
    }
    queueMicrotask(() => {
      if (document.activeElement?.tagName === "IFRAME") dock.collapseOutside(document.activeElement);
    });
  });

  /**
   * items: { label, detail?, checked?, icon?, danger?, disabled?, run?, header?, separator?, rail? }
   * rail: [{ id, label, provider?, dim?, note? }] adds a sidebar of groups; hovering one lists only the
   * items whose `rail` is its id, and a search looks through all of them.
   * Opening again from the anchor whose menu is already open closes it instead.
   */
  function openMenu(anchor, items, { search = false, width = 260, placeholder = "Search", pageSize = Infinity, onClose = null, tools = null, className = "", rail = null, railActive = null } = {}) {
    // A re-render can swap the menu's button for a new one of the same kind while the menu stays open.
    if (openMenuEl && (openMenuAnchor === anchor || (!openMenuAnchor?.isConnected && openMenuAnchor?.className === anchor.className))) {
      closeMenu();
      return null;
    }
    closeMenu();
    // Keep the opening position when a selection re-renders and detaches the anchor.
    const anchorRect = anchor.getBoundingClientRect();
    if (rail && !rail.length) rail = null;
    const menu = el("div", `ag-menu${search ? " ag-menu-keyed" : ""}${rail ? " ag-menu-railed" : ""}${className ? ` ${className}` : ""}`);
    const RAIL_WIDTH = 116;
    if (rail) width += RAIL_WIDTH;
    menu.style.width = `${width}px`;
    const list = el("div", "ag-menu-list");
    let railAt = rail ? Math.max(0, rail.findIndex((group) => group.id === railActive)) : 0;
    const railEl = rail ? el("div", "ag-menu-rail") : null;
    const railButtons = (rail || []).map((group, i) => {
      const btn = el("button", `ag-menu-rail-item${group.dim ? " dim" : ""}`);
      btn.type = "button";
      btn.tabIndex = -1;
      if (group.provider) btn.append(providerIcon(group.provider));
      btn.append(el("span", "ag-menu-rail-label", group.label));
      if (group.note) btn.dataset.tooltip = group.note;
      const choose = () => {
        if (railAt === i && !filter.trim()) return;
        railAt = i;
        if (filter.trim()) clearSearch?.();
        renderItems();
      };
      btn.addEventListener("pointerenter", () => { if (!filter.trim()) choose(); });
      btn.addEventListener("click", choose);
      railEl.append(btn);
      return btn;
    });
    let clearSearch = null;
    let filter = "";
    let visibleLimit = pageSize;
    let active = 0;
    let lastPointer = { x: -1, y: -1 };
    const rows = () => [...list.querySelectorAll(".ag-menu-item:not(:disabled)")];
    const highlight = (scroll = true) => {
      const items = rows();
      if (!items.length) return;
      active = ((active % items.length) + items.length) % items.length;
      items.forEach((row, i) => row.classList.toggle("ag-menu-active", i === active));
      if (scroll) items[active]?.scrollIntoView({ block: "nearest" });
    };
    const renderItems = () => {
      list.replaceChildren();
      const q = filter.trim().toLowerCase();
      // searchOnly: a row left out of the plain list that a search still finds.
      // With a rail and no search, only the hovered group's items; its own name is on the rail, so no heading for it.
      const railed = rail && !q ? rail[railAt].id : null;
      const matches = items.filter((item) => (!railed || item.rail === railed) && (item.header || item.separator || (!q ? !(typeof item.searchOnly === "function" ? item.searchOnly() : item.searchOnly) :
        `${item.label} ${item.detail || ""} ${item.search || ""}`.toLowerCase().includes(q))));
      railButtons.forEach((btn, i) => {
        btn.classList.toggle("on", i === railAt && !q);
        btn.classList.toggle("none", Boolean(q) && !matches.some((item) => item.rail === rail[i].id && !item.header && !item.separator));
      });
      let count = 0;
      const visible = matches.filter((item) => item.header || item.separator || item.fixed || ++count <= visibleLimit);
      const nativeSources = new Set(visible.filter((item) => !item.header).map((item) => item.nativeSource).filter(Boolean));
      if (count > visibleLimit) visible.push({
        label: "Show more",
        more: true,
        keep: true,
        run: () => { visibleLimit += pageSize; },
      });
      let lastHeader = null;
      for (const item of visible) {
        if (item.header) {
          const several = item.sourceName && nativeSources.size > 1;
          if (railed && !several) {
            lastHeader = null;
            continue;
          }
          const heading = railed ? item.sourceName : several ? `Native (${item.sourceName})${item.suffix || ""}` : item.header;
          lastHeader = el("div", "ag-menu-head", heading);
          if (item.provider && !railed) lastHeader.prepend(providerIcon(item.provider));
          continue;
        }
        if (item.separator) {
          if (!q) list.append(el("div", "ag-menu-sep"));
          continue;
        }
        if (!item.more && lastHeader) {
          list.append(lastHeader);
          lastHeader = null;
        }
        const row = el("button", `ag-menu-item${item.checked ? " on" : ""}${item.danger ? " danger" : ""}${item.sub && !q ? " sub" : ""}`);
        row.type = "button";
        row.disabled = Boolean(item.disabled);
        if (search) row.tabIndex = -1;
        if (item.icon) row.append(icon(item.icon));
        // lead: a node of its own before the label, such as a thread's provider mark.
        if (item.lead) row.append(item.lead());
        const text = el("span", "ag-menu-text");
        const labelEl = el("span", "ag-menu-label", item.label);
        text.append(labelEl);
        if (item.detail) text.append(el("span", "ag-menu-detail", item.detail));
        row.append(text);
        // Ellipsis on the label or hint: hover shows the full string.
        row.addEventListener("pointerover", () => {
          const cut = (node) => node && node.scrollWidth > node.clientWidth + 1;
          const detailEl = text.querySelector(".ag-menu-detail");
          if (cut(detailEl)) row.dataset.tooltip = item.detail;
          else if (cut(labelEl)) row.dataset.tooltip = item.label;
          else row.removeAttribute("data-tooltip");
        });
        if (item.checked) row.append(icon("check", "ag-ico ag-menu-check"));
        if (item.star) {
          const star = el("span", `ag-star${item.star.on ? " on" : ""}`, item.star.on ? "★" : "☆");
          star.dataset.tooltip = item.star.on ? "Remove from favourites" : "Add to favourites (Ctrl+' cycles them)";
          star.addEventListener("click", (event) => {
            // Starring keeps the menu open.
            event.stopPropagation();
            event.preventDefault();
            item.star.on = !item.star.on;
            star.classList.toggle("on", item.star.on);
            star.textContent = item.star.on ? "★" : "☆";
            item.star.toggle(item.star.on);
          });
          row.append(star);
        }
        row.addEventListener("click", () => {
          if (!item.keep) {
            closeMenu();
            item.run?.();
            return;
          }
          // A pick in a group (one of several in the menu) keeps the menu open for the others.
          for (const other of items) if (other.group && other.group === item.group) other.checked = other === item;
          item.run?.();
          renderItems();
        });
        if (item.keep) row.addEventListener("dblclick", () => closeMenu());
        if (search) {
          // The pointer moves the one highlight; a list scrolling under a still pointer doesn't.
          row.addEventListener("pointermove", (event) => {
            if (event.clientX === lastPointer.x && event.clientY === lastPointer.y) return;
            lastPointer = { x: event.clientX, y: event.clientY };
            const at = rows().indexOf(row);
            if (at < 0 || at === active) return;
            active = at;
            highlight(false);
          });
        }
        list.append(row);
      }
      if (!list.childElementCount) list.append(el("div", "ag-menu-empty", "Nothing matches"));
      if (search) {
        active = 0;
        highlight();
      }
      if (menu.isConnected) positionMenu();
    };
    if (search) {
      const input = el("input", "ag-menu-search");
      input.type = "search";
      input.placeholder = placeholder;
      input.addEventListener("input", () => {
        filter = input.value;
        visibleLimit = pageSize;
        renderItems();
      });
      clearSearch = () => {
        input.value = "";
        filter = "";
        visibleLimit = pageSize;
      };
      input.addEventListener("keydown", (event) => {
        // Left and right step through the rail's groups while there's no search text to move through.
        if (rail && !input.value && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          event.preventDefault();
          railAt = (railAt + (event.key === "ArrowRight" ? 1 : -1) + rail.length) % rail.length;
          renderItems();
          return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const items = rows();
          if (!items.length) return;
          active += event.key === "ArrowDown" ? 1 : -1;
          highlight();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          const items = rows();
          (items[active] || items[0])?.click();
        }
      });
      menu.append(input);
      setTimeout(() => input.focus(), 0);
    }
    if (tools) menu.append(tools(renderItems));
    if (rail) menu.append(elWith("div", "ag-menu-body", railEl, list));
    else menu.append(list);
    renderItems();
    // Inside a modal dialog the menu must sit in its top layer, or the dialog covers it and makes it inert.
    (anchor.closest?.("dialog[open]") || document.body).append(menu);
    function positionMenu() {
      menu.style.maxHeight = `${window.innerHeight - 24}px`;
      const rect = anchor.isConnected ? anchor.getBoundingClientRect() : anchorRect;
      const mh = Math.min(menu.offsetHeight, window.innerHeight - 24);
      let top = rect.bottom + 6;
      if (top + mh > window.innerHeight - 8) top = Math.max(8, rect.top - mh - 6);
      const left = Math.min(rect.left, window.innerWidth - width - 8);
      menu.style.top = `${Math.max(8, top)}px`;
      menu.style.left = `${Math.max(8, left)}px`;
    }
    positionMenu();
    openMenuEl = menu;
    openMenuAnchor = anchor;
    openMenuOnClose = onClose;
    setTimeout(() => document.addEventListener("mousedown", onMenuOutside, true), 0);
    return menu;
  }

  /** A model menu for other parts of the app (the plugin merge): resolves { provider, model }, or null when closed. */
  function pickModel(anchor, { placeholder = "Search models" } = {}) {
    return new Promise((resolve) => {
      const p = prefs();
      const current = providerAvailable(p.provider) ? { provider: p.provider, model: p.models?.[p.provider] || "default" } : null;
      let picked = null;
      const items = [];
      for (const provider of PROVIDERS) {
        if (!providerAvailable(provider)) continue;
        items.push(...modelMenuItems(provider, modelsOf(provider), (m) => ({
          label: m.label,
          detail: m.id !== m.label ? m.id : m.description,
          search: `${provider} ${PROVIDER_LABEL[provider] || ""} ${m.id}`,
          checked: current?.provider === provider && current.model === m.id,
          run: () => { picked = { provider, model: m.id }; },
        })));
      }
      if (!items.length) items.push({ label: "No agent provider is available", disabled: true });
      // closeMenu calls onClose before the row's run, so read the pick a tick later.
      if (!openMenu(anchor, items, { search: true, width: 300, placeholder, onClose: () => queueMicrotask(() => resolve(picked)) })) resolve(null);
    });
  }

  /* ---------- modal helper ---------- */

  function modal(cls, onClose, canClose) {
    const root = el("div", `ag-modal ${cls}`);
    const backdrop = el("div", "ag-modal-backdrop");
    const panel = el("div", "ag-modal-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    root.append(backdrop, panel);
    let releaseTrap = null;
    const close = () => {
      if (!root.isConnected || (canClose && !canClose())) return;
      releaseTrap?.();
      releaseTrap = null;
      root.remove();
      modalStack.splice(modalStack.indexOf(close), 1);
      onClose?.();
    };
    backdrop.addEventListener("mousedown", (event) => {
      event.preventDefault();
      close();
    });
    modalStack.push(close);
    document.body.append(root);
    requestAnimationFrame(() => {
      if (!root.isConnected) return;
      releaseTrap = window.scribeFocusTrap?.bind(panel);
    });
    return { root, panel, close };
  }
  const modalStack = [];

  /* ---------- questions: ask_user and the providers' own ---------- */

  /** What the user has entered so far, per question item: kept across re-renders and the form dialog. */
  const questionDrafts = new Map();
  const questionForms = new Map();
  function questionDraft(id) {
    let draft = questionDrafts.get(id);
    if (!draft) questionDrafts.set(id, (draft = { picks: new Map(), values: new Map(), notes: new Map(), onChange: null }));
    return draft;
  }
  const questionType = (q) => q.type || "choice";
  function questionAnswered(q, draft) {
    if (questionType(q) === "choice") return (draft.picks.get(q.id) || []).length > 0 || Boolean(draft.notes.get(q.id)?.trim());
    return Boolean((draft.values.get(q.id) || "").trim());
  }
  /** An answer as the user gave it: option labels for choices, the value otherwise. */
  function questionAnswerText(q, values) {
    return questionType(q) === "choice" ? values.map((id) => q.options.find((o) => o.id === id)?.label || id) : values.filter((v) => v.trim());
  }

  /** The questions as fields that write into the draft. */
  function questionFields(it, draft, onChange, numbered) {
    const list = el("div", "ag-q-list");
    it.questions.forEach((q, index) => {
      const block = el("div", "ag-q");
      block.dataset.q = q.id;
      const changed = () => {
        block.classList.remove("missing");
        onChange?.();
        draft.onChange?.();
      };
      const top = el("div", "ag-q-top");
      if (numbered) top.append(el("span", "ag-q-num", String(index + 1)));
      if (q.header) top.append(el("span", "ag-q-header", q.header));
      if (q.optional) top.append(el("span", "ag-q-optional", "Optional"));
      if (top.childElementCount) block.append(top);
      block.append(el("div", "ag-q-prompt", q.prompt));
      const type = questionType(q);
      if (type === "choice") {
        const opts = el("div", `ag-q-opts${q.multi ? " multi" : ""}`);
        const sync = () => {
          const cur = new Set(draft.picks.get(q.id) || []);
          for (const x of opts.children) {
            x.classList.toggle("on", cur.has(x.dataset.opt));
            x.setAttribute("aria-pressed", String(cur.has(x.dataset.opt)));
          }
        };
        for (const o of q.options) {
          const b = button("", "ag-q-opt", () => {
            const cur = new Set(draft.picks.get(q.id) || []);
            if (q.multi) {
              if (cur.has(o.id)) cur.delete(o.id);
              else cur.add(o.id);
            } else {
              const was = cur.has(o.id);
              cur.clear();
              if (!was) cur.add(o.id);
            }
            draft.picks.set(q.id, [...cur]);
            sync();
            changed();
          });
          b.dataset.opt = o.id;
          b.append(el("span", "ag-q-mark"));
          const text = el("span", "ag-q-opt-text");
          text.append(el("span", "ag-q-label", o.label));
          if (o.description) text.append(el("span", "ag-q-desc", o.description));
          b.append(text);
          opts.append(b);
        }
        sync();
        block.append(opts);
      } else if (type === "scale") {
        const min = q.min ?? 1;
        const max = q.max ?? 5;
        const row = el("div", "ag-q-scale");
        row.style.setProperty("--steps", String(max - min + 1));
        const sync = () => {
          for (const x of row.children) x.classList.toggle("on", x.dataset.value === draft.values.get(q.id));
        };
        for (let v = min; v <= max; v++) {
          const b = button(String(v), "ag-q-step", () => {
            draft.values.set(q.id, draft.values.get(q.id) === String(v) ? "" : String(v));
            sync();
            changed();
          });
          b.dataset.value = String(v);
          row.append(b);
        }
        sync();
        block.append(row);
        if (q.minLabel || q.maxLabel) {
          const ends = el("div", "ag-q-scale-ends");
          ends.append(el("span", null, q.minLabel || ""), el("span", null, q.maxLabel || ""));
          block.append(ends);
        }
      } else {
        const long = type === "text" && q.long;
        const input = el(long ? "textarea" : "input", "ag-input ag-q-input");
        if (long) input.rows = 4;
        if (type === "number") {
          input.type = "number";
          input.step = "any";
          if (q.min !== undefined) input.min = String(q.min);
          if (q.max !== undefined) input.max = String(q.max);
        }
        input.placeholder = q.placeholder || (type === "number" ? "A number" : "Your answer");
        input.value = draft.values.get(q.id) || "";
        input.addEventListener("input", () => {
          draft.values.set(q.id, input.value);
          changed();
        });
        block.append(input);
      }
      if (type !== "text") {
        const other = el("input", "ag-input small ag-q-note");
        other.placeholder = type === "choice" ? "Other / add detail" : "Add detail";
        other.value = draft.notes.get(q.id) || "";
        other.addEventListener("input", () => {
          draft.notes.set(q.id, other.value);
          changed();
        });
        block.append(other);
      }
      list.append(block);
    });
    return list;
  }

  /** Sends the answers; marks unanswered required questions instead. Resolves true once sent. */
  async function submitQuestion(it, draft, root) {
    const missing = it.questions.filter((q) => !q.optional && !questionAnswered(q, draft));
    if (missing.length) {
      for (const q of missing) root.querySelector(`.ag-q[data-q="${CSS.escape(q.id)}"]`)?.classList.add("missing");
      root.querySelector(".ag-q.missing")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return false;
    }
    const answers = Object.fromEntries(
      it.questions.map((q) => [q.id, questionType(q) === "choice" ? draft.picks.get(q.id) || [] : [(draft.values.get(q.id) || "").trim()].filter(Boolean)])
    );
    const notes = Object.fromEntries(it.questions.map((q) => [q.id, (draft.notes.get(q.id) || "").trim()]).filter(([, v]) => v));
    try {
      await api("POST", `/questions/${encodeURIComponent(it.requestId)}`, { answers, notes });
      questionDrafts.delete(it.id);
      return true;
    } catch (err) {
      notice(err.message);
      return false;
    }
  }

  /** Many questions (ask_user's dialog display): the form over the app. Closing keeps the draft. */
  function openQuestionForm(it) {
    if (it.status !== "pending") return;
    questionForms.get(it.id)?.();
    const draft = questionDraft(it.id);
    const { panel, close } = modal("ag-qform", () => questionForms.delete(it.id));
    questionForms.set(it.id, close);
    panel.setAttribute("aria-label", it.title || "Questions");
    const head = el("div", "ag-qform-head");
    const titles = el("div", "ag-qform-titles");
    titles.append(el("h2", "ag-modal-title", it.title || "The agent has questions"), el("p", "ag-modal-hint", `${it.questions.length} questions`));
    head.append(icon("question", "ag-qform-ico"), titles, button(icon("close"), "ag-icon-btn small", () => close(), "Close (your answers are kept)"));
    const progress = el("div", "ag-qform-progress");
    const bar = el("span", "ag-qform-bar");
    const fill = el("span", "ag-qform-fill");
    const count = el("span", "ag-qform-count");
    bar.append(fill);
    progress.append(bar, count);
    const update = () => {
      const done = it.questions.filter((q) => questionAnswered(q, draft)).length;
      fill.style.width = `${(done / it.questions.length) * 100}%`;
      count.textContent = `${done} of ${it.questions.length} answered`;
    };
    update();
    const body = el("div", "ag-qform-body");
    body.append(questionFields(it, draft, update, true));
    const submit = async () => {
      if (await submitQuestion(it, draft, body)) close();
    };
    const actions = el("div", "ag-modal-actions ag-qform-actions");
    actions.append(
      progress,
      button("Skip all", "ag-btn small ghost", async () => {
        await api("POST", `/questions/${encodeURIComponent(it.requestId)}`, { skip: true }).then(close, (err) => notice(err.message));
      }),
      button("Submit", "ag-btn primary", submit)
    );
    panel.append(head, body, actions);
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        submit();
      }
    });
    requestAnimationFrame(() => body.querySelector("button, input, textarea")?.focus({ preventScroll: true }));
  }
  function closeQuestionForm(id) {
    questionForms.get(id)?.();
    questionDrafts.delete(id);
  }


  /* ---------- rewind confirmation ---------- */

  /** Resolves { keepChanges } to go ahead, or null. Only asked when the rewind would drop more than the one turn. */
  function confirmRewind({ turns, files, page, resend }) {
    return new Promise((resolve) => {
      const { panel, close } = modal("ag-confirm");
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        close();
        resolve(value);
      };
      modalStack[modalStack.length - 1] = () => finish(null);
      const later = turns - 1;
      panel.append(
        el("h2", "ag-modal-title", resend ? "Retry this message?" : "Edit this message?"),
        el("p", "ag-modal-hint", `The chat goes back to just before it${later ? `: this turn and the ${later} after it are removed` : ": its reply is removed"}.`)
      );
      let undo = null;
      if (files || page) {
        const what = [files ? `${files} file${files === 1 ? "" : "s"}` : "", page ? "the page" : ""].filter(Boolean).join(" and ");
        const label = el("label", "ag-check");
        undo = el("input");
        undo.type = "checkbox";
        undo.checked = true;
        label.append(undo, el("span", null, `Also undo their changes to ${what}`));
        panel.append(label);
      }
      const actions = el("div", "ag-modal-actions");
      actions.append(
        el("span", "ag-grow"),
        button("Cancel", "ag-btn small", () => finish(null)),
        button(resend ? "Retry" : "Edit", "ag-btn small primary", () => finish({ keepChanges: undo ? !undo.checked : false }))
      );
      panel.append(actions);
      actions.lastElementChild.focus();
    });
  }

  /* ---------- workspace picker ---------- */

  /**
   * opts.files: "open" lists files too and picks one; "save" keeps the filename in the input and
   * the destination in the folder browser. initial is a full file path; opts.name is the fallback.
   */
  /** opts.remember: { label, checked } adds a checkbox under the path; its state is written back to it. */
  function pickWorkspace(initial, opts = {}) {
    const files = opts.files === "open" || opts.files === "save" ? opts.files : "";
    const sep = (dir) => (/\\/.test(dir) || /^[A-Za-z]:/.test(dir) ? "\\" : "/");
    const joinPath = (dir, name) => (dir ? dir.replace(/[\\/]+$/, "") + sep(dir) + name : name);
    const saving = files === "save";
    const initialPath = initial || "";
    const split = Math.max(initialPath.lastIndexOf("/"), initialPath.lastIndexOf("\\"));
    let saveDir = split >= 0 ? initialPath.slice(0, split + 1) : prefs().recentWorkspaces[0] || "";
    return new Promise((resolve) => {
      const { panel, close: closeModal } = modal("ag-ws");
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        closeModal();
        resolve(value);
      };
      const title = el("h2", "ag-modal-title", opts.title || "Workspace folder");
      const hint = el("p", "ag-modal-hint", opts.hint ?? "Where the agent reads, edits, and runs commands for this thread.");
      const row = el("div", "ag-ws-row");
      const input = el("input", "ag-input");
      input.type = "text";
      input.placeholder = saving ? "File name" : files ? "C:\\path\\to\\file.txt" : "C:\\path\\to\\project";
      input.value = saving ? initialPath.slice(split + 1) || opts.name || "untitled.txt" : initial || prefs().recentWorkspaces[0] || "";
      if (saving) input.setAttribute("aria-label", "File name");
      // A name typed without an extension gets the suggested name's ("notes" → "notes.md").
      const defaultExt = saving ? /.(\.[^.]+)$/.exec(input.value)?.[1] || "" : "";
      const submit = () => {
        let value = input.value.trim();
        if (defaultExt && value && !value.startsWith(".") && !/.\.[^.]+$/.test(value)) value += defaultExt;
        if (saving && (!saveDir || !value || /[\\/]/.test(value) || value === "." || value === "..")) {
          input.setCustomValidity(!saveDir ? "Choose a folder first." : "Enter a file name without a folder path.");
          input.reportValidity();
          return;
        }
        finish(saving ? joinPath(saveDir, value) : value || null);
      };
      const use = button(opts.action || "Use folder", "ag-btn primary", submit);
      input.addEventListener("input", () => input.setCustomValidity(""));
      row.append(input, use);
      const used = el("div", "ag-ws-used");
      const withThreads = opts.used === false || files ? [] : threadWorkspaces();
      if (withThreads.length) {
        const usedHeading = helpHeading("Workspaces with threads", "Counts include all non-archived threads, including inactive workers and helpers nested under their parent threads. With Workers off, a workspace containing only inactive workers can be absent from the thread list. Search for the folder path in the Workspaces thread list to find its threads, including workers, helpers, and older threads.");
        usedHeading.classList.add("ag-ws-used-label");
        used.append(usedHeading);
        for (const { path: dir, n } of withThreads) {
          const item = button("", "ag-ws-used-item", () => finish(dir), dir);
          item.append(icon("box"), el("span", "ag-ws-used-name", R.basename(dir)), el("span", "ag-ws-used-count", n === 1 ? "1 thread" : `${n} threads`));
          if (missingFor(dir)) item.append(el("span", "ag-tag", "missing"));
          used.append(item);
        }
      }
      const browser = el("div", "ag-ws-browser");
      const crumbs = el("div", "ag-ws-path");
      const list = el("div", "ag-ws-list");
      browser.append(crumbs, list);
      const load = async (dir) => {
        list.replaceChildren(el("div", "ag-muted ag-ws-loading", "Loading…"));
        try {
          const data = files ? await listFiles(dir) : await api("GET", `/fs?path=${encodeURIComponent(dir || "")}`);
          crumbs.replaceChildren();
          if (data.parent !== null && data.parent !== undefined) {
            crumbs.append(button("↑", "ag-btn ghost small", () => load(data.parent), "Up", false));
          }
          crumbs.append(el("span", "ag-ws-cur", data.path || "This PC"));
          if (data.vcs || data.repo) crumbs.append(el("span", "ag-tag", data.vcs || "git"));
          if (saving) {
            saveDir = data.exists === false ? "" : data.path || "";
            input.setCustomValidity("");
          } else if (data.path) input.value = data.path;
          list.replaceChildren();
          for (const d of data.dirs) {
            const item = button(d.name, "ag-ws-dir", () => load(d.path));
            item.prepend(icon("folder"));
            if (!files) item.addEventListener("dblclick", () => finish(d.path));
            list.append(item);
          }
          for (const f of files ? data.files || [] : []) {
            const item = button(f.name, "ag-ws-dir ag-ws-file", () => {
              input.value = saving ? f.name : f.path;
              for (const other of list.querySelectorAll(".ag-ws-file.is-picked")) other.classList.remove("is-picked");
              item.classList.add("is-picked");
            });
            item.prepend(icon("read"));
            item.addEventListener("dblclick", () => finish(f.path));
            list.append(item);
          }
          if (!list.childElementCount) list.append(el("div", "ag-muted ag-ws-loading", data.exists === false ? "Folder not found" : files ? "Empty folder" : "No subfolders"));
        } catch (err) {
          list.replaceChildren(el("div", "ag-muted", err.message));
        }
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") submit();
        if (event.key === "Escape") {
          // Handled here, so the chat's own Escape does not close what is under the picker too.
          event.preventDefault();
          finish(null);
        }
      });
      const actions = el("div", "ag-modal-actions");
      actions.append(button(saving ? "Choose folder" : "Browse here", "ag-btn ghost", async () => {
        if (!saving) return load(input.value.trim());
        const dir = await pickWorkspace(saveDir, { title: "Save in folder", hint: "", action: "Use folder", used: false });
        if (dir) await load(dir);
      }), el("span", "ag-grow"));
      // opts.clear: a button that resolves "" (no folder), apart from Cancel's null.
      if (opts.clear) actions.append(button(opts.clear, "ag-btn", () => finish("")));
      actions.append(button("Cancel", "ag-btn", () => finish(null)));
      panel.append(...(hint.textContent ? [title, hint, row] : [title, row]));
      if (opts.remember) {
        const box = el("input");
        box.type = "checkbox";
        box.checked = Boolean(opts.remember.checked);
        box.addEventListener("change", () => { opts.remember.checked = box.checked; });
        const check = el("label", "ag-check ag-ws-remember");
        check.append(box, el("span", null, opts.remember.label));
        panel.append(check);
      }
      if (used.childElementCount) panel.append(used);
      panel.append(browser, actions);
      load(saving ? saveDir : input.value.trim());
      setTimeout(() => {
        input.focus();
        // Select the name without its extension, so typing replaces just that.
        if (saving) input.setSelectionRange(0, input.value.length - defaultExt.length);
      }, 0);
      // Esc from the modal stack resolves as cancel.
      modalStack[modalStack.length - 1] = () => finish(null);
    });
  }

  /** Files and folders in a folder (the board's file API, not the agent one). */
  async function listFiles(dir) {
    const res = await fetch(`/api/files/list?path=${encodeURIComponent(dir || "")}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  /* ---------- Hook rules (Agent harness → Hooks) ---------- */

  const HOOK_MATCH = { keyword: "contains", regex: "regex", tool: "tool name", question: "question" };
  const HOOK_EVENT = { any: "anything", prompt: "your message", text: "agent text", reasoning: "agent thinking", tool_call: "tool call", tool_result: "tool result", turn_end: "end of turn" };
  const HOOK_ACTION = {
    flag: { label: "Flag", text: "Label", hint: "Shown on the item. Leave empty to show the pattern.", placeholder: "e.g. Force push" },
    context: { label: "Tell the agent", text: "Message to the agent", hint: "Sent into the running turn, once per turn.", placeholder: "e.g. Never push to main; open a pull request instead." },
    ask: { label: "Ask me first", text: "Why", hint: "Shown with the approval.", placeholder: "Optional" },
    block: { label: "Block", text: "Reason", hint: "The agent is told this when the call is denied.", placeholder: "Optional" },
    signal: { label: "Signal", text: "Signal name", hint: "Sent to Scribe's own UI as an agent_intent event. For building on hooks; the chat shows nothing.", placeholder: "e.g. deploy" },
  };

  function hookRules() {
    return prefs().hookRules || [];
  }

  async function saveHookRules(rules) {
    const view = await api("PUT", "/hooks", { rules });
    S.config.prefs = { ...prefs(), hookRules: view.rules };
    return view;
  }

  /**
   * The Hooks section of the harness page (harness.js mounts it): the user's rules, what each
   * provider lets a rule hold, and whether Claude threads run Claude Code's own hooks.
   */
  const hookSettings = {
    hookList: null,
    hookCoverage: null,
    claude: null,
    mount(node) {
      this.hookList = el("div", "ag-hook-rules");
      const hookActions = el("div", "settings-actions");
      hookActions.append(button("Add rule", "ag-btn", () => editHookRule(null)));
      this.hookCoverage = el("div", "ag-hook-coverage");
      this.claude = el("div");
      node.append(
        helpHeading(
          "Rules",
          "A rule watches every chat: your messages, the agent's text and thinking, its tool calls and their results. When it matches it can mark the item, tell the agent something, have you approve the tool call, or block it. A rule only ever tightens what a thread may do. Turn them off for one thread from its menu."
        ),
        this.hookList,
        hookActions,
        helpHeading(
          "What a hook can hold",
          "Ask and Block act before a tool call runs only where the provider lets Scribe hold the call. A call that is only seen is already running: Block then stops the turn, and Ask can only mark the call."
        ),
        this.hookCoverage,
        helpHeading(
          "Claude Code's own hooks",
          "Hooks from your Claude Code settings files and plugins are written for your own terminal sessions. One that fails closed, such as a plugin that checks each tool call with a local service, can deny every tool in Scribe without saying why. Off by default; Scribe's own checks run either way. Applies from a thread's next message."
        ),
        this.claude
      );
      void this.render();
    },
    async render() {
      this.renderClaude();
      let view;
      try {
        view = await api("GET", "/hooks");
      } catch (err) {
        this.hookList.replaceChildren(el("div", "ag-muted", err.message));
        return;
      }
      S.config.prefs = { ...prefs(), hookRules: view.rules };
      this.hookList.replaceChildren();
      if (!view.rules.length) this.hookList.append(el("div", "ag-muted", "None yet."));
      for (const rule of view.rules) {
        const row = el("div", "setting-row ag-hook-rule");
        const label = el("span", "ag-hook-text");
        const needsClassifier = rule.match === "question" && !view.classifier;
        label.append(
          el("strong", null, rule.pattern),
          el("span", "ag-muted", ` · ${HOOK_MATCH[rule.match]} · ${HOOK_EVENT[rule.event]} · ${HOOK_ACTION[rule.action].label}${needsClassifier ? " · needs a classifier (General settings)" : ""}`)
        );
        const on = switchControl(
          () => rule.enabled,
          () => {
            rule.enabled = !rule.enabled;
            void saveHookRules(view.rules).catch((err) => {
              notice(err.message);
              void this.render();
            });
          }
        );
        on.setAttribute("aria-label", `Rule ${rule.pattern}`);
        row.append(label, on, button("Edit", "ag-btn small", () => editHookRule(rule, view.rules)));
        this.hookList.append(row);
      }
      const table = el("table", "ag-hook-table");
      const head = el("tr");
      head.append(el("th", null, "Provider"), el("th", null, "Held before it runs"), el("th", null, "Only seen"));
      table.append(head);
      for (const row of view.coverage) {
        const tr = el("tr");
        tr.append(el("th", null, row.label), el("td", null, row.held), el("td", row.observed ? null : "ag-muted", row.observed || "Nothing"));
        table.append(tr);
      }
      this.hookCoverage.replaceChildren(table);
    },
    /** Whether Claude threads run the hooks from Claude Code's settings files and plugins (prefs). */
    renderClaude() {
      if (!this.claude) return;
      const toggle = switchControl(
        () => Boolean(prefs().claudeHooks),
        async () => {
          try {
            S.config.prefs = await api("PUT", "/prefs", { claudeHooks: !prefs().claudeHooks });
          } catch (err) {
            notice(err.message);
          }
          this.renderClaude();
        }
      );
      this.claude.replaceChildren(
        settingRow("Run Claude Code hooks in Claude threads", toggle, { id: "ag-claude-hooks-label" })
      );
    },
  };

  /** Add (rule null) or edit one of the user's hook rules. `rules` is the list it is in. */
  function editHookRule(rule, rules = hookRules()) {
    const { panel, close } = modal("ag-source ag-hook");
    const field = (label, control, hint) => {
      const wrap = el("label", "ag-field");
      const caption = el("span", "ag-field-label", label);
      control.setAttribute("aria-label", label);
      if (hint) { caption.dataset.tooltip = hint; caption.setAttribute("aria-description", hint); }
      wrap.append(caption, control);
      return { wrap, caption };
    };
    const select = (options, value) => {
      const node = el("select", "ag-input");
      for (const [id, label] of options) {
        const opt = el("option", null, label);
        opt.value = id;
        node.append(opt);
      }
      node.value = value;
      return node;
    };
    const match = select(
      [["keyword", "Contains the text"], ["regex", "Matches the regular expression"], ["tool", "Tool name contains"], ["question", "Question for the classifier"]],
      rule?.match || "keyword"
    );
    const pattern = el("input", "ag-input");
    pattern.value = rule?.pattern || "";
    pattern.spellcheck = false;
    const event = select(Object.entries(HOOK_EVENT).map(([id, label]) => [id, label[0].toUpperCase() + label.slice(1)]), rule?.event || "any");
    const action = select(["flag", "context", "ask", "block", "signal"].map((id) => [id, HOOK_ACTION[id].label]), rule?.action || "flag");
    const text = el("input", "ag-input");
    text.value = rule?.text || "";
    const threshold = el("input", "ag-input");
    threshold.type = "number";
    threshold.min = "50";
    threshold.max = "100";
    threshold.step = "5";
    threshold.value = String(Math.round((rule?.threshold ?? 0.7) * 100));
    const textField = field("Label", text);
    const thresholdField = field("Match when at least this sure (%)", threshold, "How sure the classifier must be that the answer is yes. Higher matches less often.");
    const patternField = field("Pattern", pattern);
    const note = el("p", "ag-muted ag-hook-note");
    const sync = () => {
      const question = match.value === "question";
      patternField.caption.textContent = question ? "Question" : match.value === "tool" ? "Tool name" : "Pattern";
      pattern.placeholder = question ? "A yes/no question, e.g. Does this delete files outside the workspace?" : match.value === "regex" ? "e.g. rm\\s+-rf|git push .*--force" : match.value === "tool" ? "e.g. Bash, page_show" : "e.g. --force";
      thresholdField.wrap.hidden = !question;
      // A tool name is only there on a tool call or its result.
      for (const opt of event.options) opt.hidden = match.value === "tool" && opt.value !== "tool_call" && opt.value !== "tool_result";
      if (match.value === "tool" && event.selectedOptions[0]?.hidden) event.value = "tool_call";
      const what = HOOK_ACTION[action.value];
      textField.caption.textContent = what.text;
      textField.caption.dataset.tooltip = what.hint;
      textField.caption.setAttribute("aria-description", what.hint);
      text.setAttribute("aria-label", what.text);
      text.placeholder = what.placeholder;
      const gating = action.value === "ask" || action.value === "block";
      const onCall = event.value === "tool_call" || event.value === "any";
      note.textContent = !gating
        ? ""
        : onCall
          ? "Holds the call on Claude and Native. On Codex and Cursor only some calls can be held (see below the rules)."
          : action.value === "block"
            ? "Nothing can be held here, so a match stops the turn."
            : "Nothing can be held here, so a match only marks the item.";
      note.hidden = !note.textContent;
    };
    for (const control of [match, event, action]) control.addEventListener("change", sync);
    sync();
    const error = el("p", "ag-source-error");
    error.hidden = true;
    const done = async (next) => {
      try {
        await saveHookRules(next);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        return;
      }
      close();
      void hookSettings.render();
    };
    const save = () => {
      const edited = {
        ...(rule ? { id: rule.id } : {}),
        enabled: rule ? rule.enabled : true,
        match: match.value,
        pattern: pattern.value,
        event: event.value,
        action: action.value,
        text: text.value,
        ...(match.value === "question" ? { threshold: Number(threshold.value) / 100 } : {}),
      };
      return done(rule ? rules.map((r) => (r === rule ? edited : r)) : [...rules, edited]);
    };
    const actions = el("div", "ag-modal-actions");
    if (rule) actions.append(button("Remove", "ag-btn ghost danger", () => done(rules.filter((r) => r !== rule))));
    actions.append(el("span", "ag-grow"), button("Cancel", "ag-btn ghost", close), button(rule ? "Save" : "Add", "ag-btn primary", save));
    panel.append(el("h3", null, rule ? "Edit hook rule" : "New hook rule"), field("When", event).wrap, field("Match", match).wrap, patternField.wrap, thresholdField.wrap, field("Then", action).wrap, textField.wrap, note, error, actions);
    pattern.focus();
  }

  /* ---------- Custom modes (Agent harness, Modes) ---------- */

  /** Add (mode null) or edit one of the user's modes. changed runs once it is saved or removed. */
  async function editCustomMode(mode, changed) {
    const all = customModes();
    const { panel, close } = modal("ag-source ag-mode");
    const field = (label, control, hint) => {
      const wrap = el("label", "ag-field");
      const caption = el("span", "ag-field-label", label);
      control.setAttribute("aria-label", label);
      if (hint) { caption.dataset.tooltip = hint; caption.setAttribute("aria-description", hint); }
      wrap.append(caption, control);
      return wrap;
    };
    const select = (options, value) => {
      const node = el("select", "ag-input");
      for (const [id, label] of options) {
        const opt = el("option", null, label);
        opt.value = id;
        node.append(opt);
      }
      node.value = value;
      return node;
    };
    const checks = (options, isOn) => {
      const wrap = el("div", "ag-mcp-modes");
      const boxes = options.map(([id, label]) => {
        const box = el("input");
        box.type = "checkbox";
        box.value = id;
        box.checked = isOn(id);
        const row = el("label", "ag-check");
        row.append(box, el("span", null, label));
        wrap.append(row);
        return box;
      });
      return { wrap, boxes };
    };
    const name = el("input", "ag-input");
    name.value = mode?.name || "";
    name.maxLength = 40;
    name.placeholder = "e.g. Review";
    const description = el("input", "ag-input");
    description.value = mode?.description || "";
    description.maxLength = 200;
    description.placeholder = "Shown in the mode menu";
    const base = select(APPROVALS.map((a) => [a.id, `${a.label}: ${a.detail}`]), parseRung(mode?.base) || "full");
    const plan = checks([["plan", "Plan first"]], () => Boolean(mode?.plan));
    const off = mode?.off || [];
    const tools = checks(MODE_TOOLS.map((tool) => [tool.id, tool.label]), (id) => !off.includes(id));
    const toolsField = el("div", "ag-field");
    const toolsLabel = el("span", "ag-field-label", "Tools");
    toolsLabel.dataset.tooltip = "Unticked tools are taken away from the agent in this mode, whatever the rung. A mode cannot add what its highest rung does not have.";
    toolsLabel.setAttribute("aria-description", toolsLabel.dataset.tooltip);
    const note = el("p", "ag-muted ag-hook-note");
    toolsField.append(toolsLabel, tools.wrap, note);
    const mcp = select([["all", "All that the rung gets"], ["none", "None"], ["pick", "Only these"]], Array.isArray(mode?.mcp) ? "pick" : mode?.mcp || "all");
    // Scribe's own MCP list: the global servers and every workspace's.
    let known = [];
    try {
      const { file } = await api("GET", "/mcp");
      known = [...Object.keys(file?.mcpServers || {}), ...Object.values(file?.workspaces || {}).flatMap((layer) => Object.keys(layer?.mcpServers || {}))];
    } catch {
      /* the mode's own picks still show */
    }
    const picked = Array.isArray(mode?.mcp) ? mode.mcp : [];
    const names = [...new Set([...known, ...picked])].sort();
    const servers = checks(names.map((n) => [n, n]), (n) => picked.includes(n));
    if (!names.length) servers.wrap.append(el("span", "ag-muted", "No MCP servers set up."));
    const instructions = el("textarea", "ag-input ag-mode-text");
    instructions.value = mode?.instructions || "";
    instructions.placeholder = "e.g. You are a reviewer: report findings, never fix them.";
    const approval = select([["", "Leave as it is"], ...APPROVALS.map((a) => [a.id, a.label])], mode?.approval || "");
    const web = select([["", "Leave as it is"], ...WEB_MODES.map((w) => [w.id, w.label])], mode?.web || "");
    const offNow = () => tools.boxes.filter((box) => !box.checked).map((box) => box.value);
    const sync = () => {
      servers.wrap.hidden = mcp.value !== "pick";
      note.textContent = customModeNotes(offNow()).join(" ");
      note.hidden = !note.textContent;
      web.disabled = offNow().includes("web");
      // At most the highest rung.
      for (const option of approval.options) option.disabled = Boolean(option.value) && rungRank(option.value) > rungRank(base.value);
      if (approval.selectedOptions[0]?.disabled) approval.value = "";
    };
    base.addEventListener("change", sync);
    mcp.addEventListener("change", sync);
    for (const box of tools.boxes) box.addEventListener("change", sync);
    sync();
    const error = el("p", "ag-source-error");
    error.hidden = true;
    const done = async (next) => {
      try {
        S.config.prefs = await api("PUT", "/prefs", { customModes: next });
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        return;
      }
      close();
      changed?.();
      for (const view of views()) view.renderComposerBar();
    };
    const save = () => {
      if (!name.value.trim()) {
        error.textContent = "Give the mode a name.";
        error.hidden = false;
        return;
      }
      const edited = {
        id: mode?.id || `cm_${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`,
        name: name.value,
        description: description.value,
        base: base.value,
        ...(plan.boxes[0].checked && !plan.boxes[0].disabled ? { plan: true } : {}),
        off: offNow(),
        mcp: mcp.value === "pick" ? servers.boxes.filter((box) => box.checked).map((box) => box.value) : mcp.value,
        instructions: instructions.value,
        ...(approval.value ? { approval: approval.value } : {}),
        ...(web.value && !web.disabled ? { web: web.value } : {}),
      };
      return done(mode ? all.map((m) => (m.id === mode.id ? edited : m)) : [...all, edited]);
    };
    const actions = el("div", "ag-modal-actions");
    if (mode) actions.append(button("Remove", "ag-btn ghost danger", () => done(all.filter((m) => m.id !== mode.id))));
    actions.append(el("span", "ag-grow"), button("Cancel", "ag-btn ghost", close), button(mode ? "Save" : "Add", "ag-btn primary", save));
    panel.append(
      el("h3", null, mode ? "Edit mode" : "New mode"),
      field("Name", name),
      field("Description", description),
      field("Highest rung", base, "The most a thread in this mode may do. It can be set lower on the thread."),
      plan.wrap,
      toolsField,
      field("MCP servers", mcp, "Which servers from Scribe's MCP list a thread in this mode gets. Cursor also loads the servers in its own settings."),
      servers.wrap,
      field("Instructions", instructions, "Added to what the agent is told in every thread in this mode."),
      field("Rung when picked", approval, "Set on a thread when this mode is picked. It can still be changed on the thread, up to the highest rung."),
      field("Web when picked", web, "Set on a thread when this mode is picked. It can still be changed on the thread, unless the mode turns web tools off."),
      error,
      actions
    );
    name.focus();
  }

  /* ---------- Native harness model sources ---------- */

  /** Add (source null) or edit an endpoint. The API key field only sends a new key; it never shows the old one. */
  function editSource(source) {
    const { panel, close } = modal("ag-source");
    const field = (label, input, hint) => {
      const wrap = el("label", "ag-field");
      const caption = el("span", "ag-field-label", label);
      input.setAttribute("aria-label", label);
      if (hint) { caption.dataset.tooltip = hint; caption.setAttribute("aria-description", hint); }
      wrap.append(caption, input);
      return wrap;
    };
    const input = (value, placeholder, type = "text") => {
      const node = el("input", "ag-input");
      node.type = type;
      node.value = value || "";
      node.placeholder = placeholder;
      node.spellcheck = false;
      return node;
    };
    const name = input(source?.name, "e.g. OpenRouter");
    const baseUrl = input(source?.baseUrl, "https://api.openai.com/v1");
    const key = input("", source?.hasKey ? "Saved (type to replace)" : "sk-…", "password");
    key.autocomplete = "off";
    const models = el("textarea", "ag-input ag-source-models");
    models.value = (source?.models || []).join("\n");
    models.placeholder = "One model id per line. Leave empty to list the endpoint's models.";
    const reasoningBox = el("input");
    reasoningBox.type = "checkbox";
    reasoningBox.checked = Boolean(source?.reasoning);
    const reasoning = el("label", "ag-check");
    reasoning.append(reasoningBox, el("span", null, "Offer reasoning levels (sent as reasoning_effort)"));
    const trustedBox = el("input");
    trustedBox.type = "checkbox";
    trustedBox.checked = Boolean(source?.trusted);
    const trusted = el("label", "ag-check");
    trusted.append(trustedBox, el("span", null, "Trusted: its models may read Trusted only pages"));
    const priceRows = [];
    const priceList = el("div");
    function priceRow(model = "", saved) {
      const row = el("div", "ag-field");
      const id = input(model, "Exact model ID, e.g. vendor/model");
      const mode = el("select", "ag-input");
      for (const [value, label] of [["automatic", "Automatic"], ["custom", "Custom fixed prices"], ["unknown", "Unknown (no estimate)"]]) {
        const opt = el("option", null, label); opt.value = value; mode.append(opt);
      }
      mode.value = saved?.mode || "automatic";
      const rates = {};
      const fields = el("div");
      for (const [key, label] of [["input", "Uncached input"], ["output", "Output"], ["cacheRead", "Cache read"], ["cacheWrite", "Cache write"]]) {
        rates[key] = input(saved?.rates?.[key] ?? "", key === "input" || key === "output" ? "Required for custom prices" : "Unknown if blank");
        rates[key].inputMode = "decimal";
        fields.append(field(label, rates[key], "USD per 1M tokens. Zero means free; blank cache prices leave those tokens unpriced."));
      }
      const sync = () => { fields.hidden = mode.value !== "custom"; };
      mode.addEventListener("change", sync); sync();
      const entry = { id, mode, rates };
      priceRows.push(entry);
      row.append(field("Model ID", id), field("Pricing", mode), fields);
      if (saved?.updatedAt) row.append(el("span", "ag-muted", `Prices entered ${new Date(saved.updatedAt).toLocaleDateString()}`));
      row.append(button("Remove price entry", "ag-btn ghost", () => { priceRows.splice(priceRows.indexOf(entry), 1); row.remove(); }));
      priceList.append(row);
    }
    for (const [model, saved] of Object.entries(source?.pricing || {})) priceRow(model, saved);
    const reconfirm = el("input"); reconfirm.type = "checkbox";
    const reconfirmRow = el("label", "ag-check");
    reconfirmRow.append(reconfirm, el("span", null, "Apply these prices to the changed endpoint"));
    reconfirmRow.hidden = true;
    baseUrl.addEventListener("input", () => { reconfirmRow.hidden = !source || baseUrl.value.trim().replace(/\/+$/, "") === source.baseUrl; });
    const error = el("p", "ag-source-error");
    error.hidden = true;
    const save = async () => {
      const body = { name: name.value, baseUrl: baseUrl.value, models: models.value, reasoning: reasoningBox.checked, trusted: trustedBox.checked };
      if (key.value.trim()) body.apiKey = key.value.trim();
      try {
        const pricing = {};
        const seen = new Set();
        for (const row of priceRows) {
          const model = row.id.value.trim();
          if (!model || seen.has(model)) throw new Error("Price entries need unique, exact model IDs");
          seen.add(model);
          if (row.mode.value === "automatic") continue;
          const entry = { mode: row.mode.value };
          if (entry.mode === "custom") entry.rates = Object.fromEntries(Object.entries(row.rates).map(([key, node]) => [key, node.value.trim()]));
          Object.defineProperty(pricing, model, { value: entry, enumerable: true });
        }
        body.pricing = pricing;
        body.pricingConfirmed = reconfirm.checked;
        if (source) await api("PUT", `/model-sources/${encodeURIComponent(source.id)}`, body);
        else await api("POST", "/model-sources", body);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        return;
      }
      close();
      await sourcesChanged();
    };
    const actions = el("div", "ag-modal-actions");
    if (source) {
      actions.append(
        button("Remove", "ag-btn ghost danger", async () => {
          if (!(await app()?.confirm?.(`Remove “${source.name}”? Threads that use its models can't continue until you add it again.`, "Remove"))) return;
          await api("DELETE", `/model-sources/${encodeURIComponent(source.id)}`).catch((err) => notice(err.message));
          close();
          await sourcesChanged();
        })
      );
      if (source.hasKey) actions.append(button("Clear key", "ag-btn ghost", async () => {
        await api("PUT", `/model-sources/${encodeURIComponent(source.id)}`, { apiKey: "" }).catch((err) => notice(err.message));
        close();
        await sourcesChanged();
      }));
    }
    actions.append(el("span", "ag-grow"), button("Cancel", "ag-btn", close), button(source ? "Save" : "Add", "ag-btn primary", save));
    panel.append(
      el("h2", "ag-modal-title", source ? `Edit ${source.name}` : "Add a model source"),
      el("p", "ag-modal-hint", "Any endpoint that speaks the OpenAI Chat Completions API. Its models run through the native harness. The key is stored on this PC and never shown again."),
      field("Name", name),
      field("Base URL", baseUrl, "Up to the version, e.g. …/v1. The native harness calls /chat/completions under it, and Scribe /models when the list below is empty."),
      field("API key", key, source?.hasKey ? "Leave empty to keep the saved key." : "Leave empty for local servers that need none."),
      field("Models", models),
      reasoning,
      trusted,
      helpHeading("Model prices · USD per 1M tokens", "Automatic uses available catalog prices; verification dates and tariff discounts are unknown. Custom fixed prices replace the whole rate set. Unknown disables estimation. Removing an entry restores Automatic. Changes apply on the next turn; recorded estimates keep their original rates."),
      priceList,
      button("Add model price", "ag-btn", () => priceRow()),
      reconfirmRow,
      error,
      actions
    );
    setTimeout(() => (source ? baseUrl : name).focus(), 0);
  }

  /** Sources changed: the provider's status and model list follow them. */
  async function sourcesChanged() {
    await loadConfig();
    const data = await api("GET", "/models?provider=pi&refresh=1").catch(() => null);
    S.config.models.pi = data?.models || [];
    agentSettings.renderStatus();
    void agentSettings.renderSources();
    requestRender();
  }

  /* ---------- agent browser ---------- */

  async function loadBrowsers() {
    try {
      const data = await api("GET", "/browsers");
      S.browsers = new Map(data.browsers.map((view) => [view.threadId, view]));
    } catch {
      return;
    }
    scheduleBrowserGlow();
    for (const view of views()) view.renderHeader();
  }

  /** Open the thread's browser page in a split. Creates the session and page if needed. */
  async function openBrowserView(threadId) {
    try {
      const { tab } = await api("POST", `/threads/${encodeURIComponent(threadId)}/browser/view`);
      const key = tab?.key;
      if (!key) throw new Error("No browser view");
      app()?.openLink(key, null, { mode: "split" });
    } catch (err) {
      notice(err.message);
    }
  }

  /** Header highlight: ember while the agent drives it (or did, for 10 s); sky while the user has it. */
  function browserBtnState(view) {
    if (!view) return "";
    if (view.control === "user") return "user";
    if (view.control === "agent") return "agent";
    const at = Number(view.agentAt) || 0;
    if (at && Date.now() - at < 10000) return "agent";
    return "";
  }

  let browserGlowTimer = 0;
  function scheduleBrowserGlow() {
    clearTimeout(browserGlowTimer);
    let next = Infinity;
    const now = Date.now();
    for (const view of S.browsers.values()) {
      if (view.control === "user" || view.control === "agent") continue;
      const at = Number(view.agentAt) || 0;
      if (!at) continue;
      const until = at + 10000;
      if (until > now && until < next) next = until;
    }
    if (next < Infinity) {
      browserGlowTimer = setTimeout(() => {
        for (const v of views()) if (v.threadId) v.renderHeader();
      }, Math.min(Math.max(16, next - Date.now()), 10000));
    }
  }

  function browserLiveUrl(threadId) {
    return `/api/agent/threads/${encodeURIComponent(threadId)}/browser/live?w=480&n=2`;
  }

  /** One live SSE per thread, shared by the header hover and the latest on-screen widget. */
  const liveWatchers = new Map();

  function watchLive(img, threadId) {
    if (img._browserWatch === threadId) return;
    unwatchLive(img);
    let watch = liveWatchers.get(threadId);
    if (!watch) {
      const source = new EventSource(browserLiveUrl(threadId));
      watch = { source, imgs: new Set() };
      source.addEventListener("frame", (event) => {
        for (const node of [...watch.imgs]) if (!node.isConnected) unwatchLive(node);
        if (!watch.imgs.size) return;
        try {
          const frame = JSON.parse(event.data);
          if (!frame?.data) return;
          const src = `data:image/jpeg;base64,${frame.data}`;
          for (const node of watch.imgs) node.src = src;
        } catch {
          /* drop a bad frame */
        }
      });
      liveWatchers.set(threadId, watch);
    }
    watch.imgs.add(img);
    img._browserWatch = threadId;
  }

  function unwatchLive(img) {
    const threadId = img?._browserWatch;
    if (!threadId) return;
    img._browserWatch = null;
    const watch = liveWatchers.get(threadId);
    if (!watch) return;
    watch.imgs.delete(img);
    if (!watch.imgs.size) {
      watch.source.close();
      liveWatchers.delete(threadId);
    }
  }

  const liveThumbs = new Set();
  let thumbObserver = null;

  function pruneLiveThumb(img) {
    unwatchLive(img);
    liveThumbs.delete(img);
    thumbObserver?.unobserve(img);
  }

  function thumbOnScreen(img) {
    const r = img.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
  }

  function syncThumbStream(img, intersecting) {
    if (!img.isConnected) {
      pruneLiveThumb(img);
      return;
    }
    const show = document.visibilityState === "visible" && (intersecting ?? thumbOnScreen(img));
    if (show) watchLive(img, img.dataset.threadId);
    else unwatchLive(img);
  }

  function ensureThumbObserver() {
    if (thumbObserver) return thumbObserver;
    thumbObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) syncThumbStream(entry.target, entry.isIntersecting);
    });
    document.addEventListener("visibilitychange", () => {
      for (const img of [...liveThumbs]) syncThumbStream(img);
    });
    return thumbObserver;
  }

  function observeBrowserThumb(img, threadId) {
    img.dataset.threadId = threadId;
    liveThumbs.add(img);
    // Widgets are built off-DOM; the observer starts the stream once mounted.
    ensureThumbObserver().observe(img);
  }

  function browserPreviewTip(threadId) {
    const tip = el("div", "ag-usage-tip ag-browser-tip");
    const stage = el("div", "ag-browser-tip-stage");
    const img = el("img", "ag-browser-tip-img");
    img.alt = "";
    stage.append(img);
    tip.append(stage);
    watchLive(img, threadId);
    tip._onHide = () => unwatchLive(img);
    return tip;
  }

  /** Merge, leave or discard a thread's worktree after asking; true once it is done. */
  async function finishThreadWorktree(threadId, wt, how) {
    let st = null;
    try {
      ({ status: st } = await api("GET", `/threads/${encodeURIComponent(threadId)}/worktree`));
    } catch (err) {
      notice(err.message);
      return false;
    }
    if (how === "merge" && st) {
      if (st.dirty.length) {
        notice(`The worktree has ${st.dirty.length} uncommitted file${st.dirty.length === 1 ? "" : "s"}. Ask the agent to commit them, or use Leave branch.`);
        return false;
      }
      // Without a recorded base the server checks that the main checkout's branch holds the starting commit.
      if (wt.base && st.mainBranch !== wt.base) {
        notice(`The main checkout is on ${st.mainBranch || "a detached HEAD"}. Switch it to ${wt.base} to merge.`);
        return false;
      }
    }
    const into = wt.base || st?.mainBranch || "the main checkout's branch";
    const question =
      how === "merge"
        ? st?.ahead
          ? `Merge ${st.ahead} commit${st.ahead === 1 ? "" : "s"} from ${wt.branch} into ${into} in the main checkout, and remove the worktree folder?`
          : `${wt.branch} has no new commits. Remove the worktree folder and the branch?`
        : how === "discard"
          ? `Discard all committed and uncommitted work on ${wt.branch}, delete the branch, and remove its worktree folder? This cannot be undone. The main checkout is unchanged.`
          : `Remove the worktree folder and keep the work on ${wt.branch}?${st?.dirty.length ? ` Its ${st.dirty.length} uncommitted file${st.dirty.length === 1 ? " is" : "s are"} committed there first.` : ""}`;
    const after =
      how === "merge"
        ? `A new message to the thread then opens a worktree again from ${into} as it is then, and goes on in the same agent session.`
        : "This thread and any other threads sharing the worktree then continue in the main checkout, in fresh agent sessions.";
    if (!(await app().confirm(`${question}\n\n${after}`, how === "merge" ? "Merge" : how === "discard" ? "Discard worktree" : "Leave"))) return false;
    try {
      const res = await api("POST", `/threads/${encodeURIComponent(threadId)}/worktree`, { action: how });
      notice(res.message);
      return true;
    } catch (err) {
      notice(err.message);
      return false;
    }
  }

  /* ---------- diff viewer ---------- */

  /** Which version control a workspace folder uses ("git", "svn" or null), asked once a minute at most. */
  const vcsCache = new Map();
  function vcsOf(cwd) {
    if (!cwd) return Promise.resolve(null);
    const hit = vcsCache.get(cwd);
    if (hit && Date.now() - hit.at < 60000) return hit.value;
    const entry = { at: Date.now(), known: hit?.known, value: null };
    entry.value = api("GET", `/vcs?cwd=${encodeURIComponent(cwd)}`).then((r) => r?.vcs || null, () => null).then((vcs) => (entry.known = vcs));
    vcsCache.set(cwd, entry);
    return entry.value;
  }
  /** The cached answer, or undefined while it is not known yet. */
  function vcsKnown(cwd) {
    return vcsCache.get(cwd)?.known;
  }

  /** source: { kind: "turn"|"thread"|"git", threadId?, turnId?, cwd?, path? } */
  async function openDiff(source) {
    const { panel, close } = modal("ag-diffview");
    const head = el("div", "ag-diff-head");
    const title = el("h2", "ag-modal-title", "Changes");
    const tabs = el("div", "ag-seg");
    const actions = el("div", "ag-diff-actions");
    head.append(title, el("span", "ag-grow"), actions, tabs, button(icon("close"), "ag-icon-btn", () => close(), "Close (Esc)", false));
    const body = el("div", "ag-diff-body");
    const side = el("div", "ag-diff-files");
    const main = el("div", "ag-diff-main");
    body.append(side, main);
    panel.append(head, body);

    const thread = source.threadId ? S.threads.get(source.threadId) : null;
    const cwd = source.cwd || thread?.cwd || null;
    const kinds = [];
    if (source.turnId) kinds.push({ id: "turn", label: "This turn" });
    if (source.threadId) kinds.push({ id: "thread", label: "Thread" });
    // The working copy tab follows the workspace's version control: git, svn, or none.
    const vcs = openWorktree(thread) && !source.cwd ? "git" : await vcsOf(cwd);
    if (cwd && vcs) kinds.push({ id: "git", label: openWorktree(thread) && !source.cwd ? "Branch" : vcs === "svn" ? "SVN working copy" : "Git working tree" });
    let current = kinds.some((k) => k.id === source.kind) ? source.kind : kinds[0]?.id;
    if (!current) {
      side.replaceChildren(el("div", "ag-muted ag-pad", "Not a git or svn working copy"));
      return;
    }

    const renderTabs = () => {
      tabs.replaceChildren();
      for (const k of kinds) {
        const b = button(k.label, `ag-seg-btn${k.id === current ? " on" : ""}`, () => {
          current = k.id;
          renderTabs();
          load();
        });
        tabs.append(b);
      }
    };

    const load = async () => {
      side.replaceChildren(el("div", "ag-muted ag-pad", "Loading…"));
      main.replaceChildren();
      actions.replaceChildren();
      let files = [];
      let patch = "";
      let truncated = false;
      let intellijSource = { threadId: source.threadId, turnId: current === "turn" ? source.turnId : undefined };
      let unversioned = 0;
      try {
        if (current === "git") {
          // A worktree thread shows everything on its branch: commits and uncommitted changes since it started.
          const wt = openWorktree(thread);
          const base = wt && !source.cwd ? `&base=${wt.baseCommit}` : "";
          const info = await api("GET", `/git?cwd=${encodeURIComponent(cwd)}${base}`);
          if (info.vcs === "svn") {
            if (info.error) {
              side.replaceChildren(el("div", "ag-muted ag-pad", info.error));
              return;
            }
            title.textContent = `Changes · ${R.basename(info.svn)}${info.revision ? ` · r${info.revision}` : ""}`;
            files = info.files || [];
            patch = info.patch || "";
            truncated = !!info.truncated;
            intellijSource = { svn: info.svn };
            unversioned = info.unversioned || 0;
            actions.append(button("Refresh", "ag-btn small", () => load()));
          } else if (!info.repo) {
            side.replaceChildren(el("div", "ag-muted ag-pad", "Not a git or svn working copy"));
            return;
          } else {
            title.textContent = `Changes · ${info.branch || R.basename(info.repo)}${base ? ` since ${wt.base || "it started"}` : ""}`;
            files = info.files || [];
            intellijSource = { repo: info.repo, from: info.head, to: info.tree };
            if (files.length) {
              const p = await api("GET", `/git/patch?repo=${encodeURIComponent(info.repo)}&from=${info.head}&to=${info.tree}`);
              patch = p.patch;
              truncated = p.truncated;
            }
            actions.append(button("Refresh", "ag-btn small", () => load()));
          }
        } else {
          const turnQ = current === "turn" ? `?turn=${encodeURIComponent(source.turnId)}` : "";
          const info = await api("GET", `/threads/${encodeURIComponent(source.threadId)}/changes${turnQ}`);
          if (info.repo) intellijSource = { repo: info.repo, from: info.from, to: info.to };
          files = info.files || [];
          const p = await api("GET", `/threads/${encodeURIComponent(source.threadId)}/patch${turnQ}`);
          patch = p.patch;
          truncated = p.truncated;
          title.textContent = current === "turn" ? "Changes in this turn" : `Changes in “${thread?.title || "thread"}”`;
          if (current === "turn") {
            const turn = S.details.get(source.threadId)?.turns.get(source.turnId);
            if ((turn?.beforeTree || turn?.snapshots) && !turn.reverted) {
              actions.append(
                button("Revert turn", "ag-btn small danger", async () => {
                  if (!(await app().confirm("Undo this turn's file changes in the working copy?", "Revert"))) return;
                  try {
                    const res = await api("POST", `/threads/${encodeURIComponent(source.threadId)}/turns/${encodeURIComponent(source.turnId)}/revert`);
                    if (res.ok) {
                      notice("Reverted the turn's changes");
                      close();
                    } else notice(res.error || "Could not revert");
                  } catch (err) {
                    notice(err.message);
                  }
                })
              );
            }
          }
        }
      } catch (err) {
        side.replaceChildren(el("div", "ag-muted ag-pad", err.message));
        return;
      }
      const parsed = R.parsePatch(patch);
      side.replaceChildren();
      const totals = files.reduce((acc, f) => ({ a: acc.a + (f.added || 0), r: acc.r + (f.removed || 0) }), { a: 0, r: 0 });
      const sum = el("div", "ag-diff-sum");
      sum.append(el("span", null, `${files.length} file${files.length === 1 ? "" : "s"}`), R.counts(totals.a, totals.r));
      side.append(sum);
      if (unversioned) {
        const note = el("div", "ag-muted ag-pad", `${unversioned} unversioned item${unversioned === 1 ? "" : "s"} not shown`);
        note.dataset.tooltip = "Files and folders svn does not track, such as logs, build output and IDE settings. svn add them to list them here.";
        side.append(note);
      }
      if (!files.length) {
        main.append(el("div", "ag-empty-diff", "No changes"));
        return;
      }
      const sections = new Map();
      const setExpanded = (section, expanded) => {
        section.querySelector(".ag-diff-section-body").hidden = !expanded;
        const toggle = section.querySelector(".ag-diff-toggle");
        toggle.setAttribute("aria-expanded", String(expanded));
        const label = `${expanded ? "Collapse" : "Expand"} ${section.dataset.path}`;
        toggle.setAttribute("aria-label", label);
        toggle.dataset.tooltip = label;
      };
      const allCollapsed = () => [...sections.values()].every((section) => section.querySelector(".ag-diff-section-body").hidden);
      const updateCollapseAll = () => { collapseAll.textContent = allCollapsed() ? "Expand all" : "Collapse all"; };
      const collapseAll = button("Collapse all", "ag-btn small", () => {
        const expanded = allCollapsed();
        for (const section of sections.values()) setExpanded(section, expanded);
        updateCollapseAll();
      });
      actions.append(collapseAll);
      for (const f of files) {
        const row = button("", "ag-diff-filebtn", () => {
          const target = sections.get(f.path);
          if (target) setExpanded(target, true);
          updateCollapseAll();
          target?.scrollIntoView({ block: "start" });
          for (const b of side.querySelectorAll(".ag-diff-filebtn")) b.classList.toggle("on", b === row);
        });
        row.append(el("span", `ag-fstat s-${f.status || "M"}`, f.status || "M"), el("span", "ag-fname", R.basename(f.path)), el("span", "ag-fdir", R.dirname(f.path)), R.counts(f.added, f.removed));
        row.dataset.tooltip = f.path;
        side.append(row);
      }
      for (const f of files) {
        const pf = parsed.find((p) => p.path === f.path) || parsed.find((p) => p.path.endsWith(f.path));
        const section = el("section", "ag-diff-section");
        section.dataset.path = f.path;
        const sh = el("div", "ag-diff-section-head");
        const content = el("div", "ag-diff-section-body");
        const toggle = button("", "ag-diff-toggle", () => {
          setExpanded(section, content.hidden);
          updateCollapseAll();
        });
        toggle.append(icon("chevron"), el("span", `ag-fstat s-${f.status || "M"}`, f.status || "M"), el("span", "ag-fpath", f.oldPath ? `${f.oldPath} → ${f.path}` : f.path), R.counts(f.added, f.removed));
        sh.append(toggle);
        section.append(sh, content);
        setExpanded(section, true);
        if (pf) {
          const diff = R.renderDiffFile(pf);
          window.scribeIntegrations?.decorateDiff(sh, diff, intellijSource, { ...pf, path: f.path }, notice);
          content.append(diff);
        }
        else content.append(el("div", "ag-muted ag-pad", f.binary ? "Binary file" : "No text diff"));
        if (!pf) window.scribeIntegrations?.decorateDiff(sh, null, intellijSource, f, notice);
        sections.set(f.path, section);
        main.append(section);
      }
      if (truncated) main.append(el("div", "ag-muted ag-pad", "The diff was cut off because it is very large."));
      if (source.path) sections.get(source.path)?.scrollIntoView({ block: "start" });
    };
    renderTabs();
    load();
  }

  /* ---------- chat view ---------- */

  class ChatView {
    /** variant: "side" | "full" | "dock" | "helper"; floating helpers keep the dock layout. */
    constructor(variant, floating = variant === "dock") {
      this.variant = variant;
      this.floating = floating;
      this.threadId = null;
      /** A thread that does not exist yet: { scope, settings }. */
      this.draft = null;
      this.expanded = new Set();
      this.dirtyTurns = new Set();
      this.dirtyAll = false;
      this.raf = 0;
      this.mdTimers = new Map();
      /** Built transcript steps by item id: { sig, node }. A step whose sig is unchanged is kept as it is (#431). */
      this.itemNodes = new Map();
      // Closed explore groups: key -> fill(body), run the first time the group opens.
      this.groupFills = new Map();
      /** Files waiting in the composer: { name, mimeType, size, data (base64), url (blob: for previews) }. */
      this.attachments = [];
      /** The page tab the floating chat's draft belongs to (it follows the active page). */
      this.draftTab = null;
      /** The composer moved to another layout; what is left here is not the user's to save. */
      this.handedOff = false;
      this.mentions = [];
      this.mentionGen = 0;
      this.mentionTimer = 0;
      this.mentionLoading = false;

      this.root = el("div", `ag-view ag-view-${variant}`);
      this.header = el("div", "ag-thead");
      this.scroll = el("div", "ag-scroll");
      this.transcript = el("div", "ag-transcript");
      this.scroll.append(this.transcript);
      // Queued messages sit below the scroll, so rows arriving above never push them around.
      this.queueDock = el("div", "ag-queue-dock");
      this.queueList = el("div", "ag-transcript ag-queue");
      const queueClip = el("div", "ag-queue-clip");
      queueClip.append(this.queueList);
      this.queueDock.append(queueClip);
      this.composer = this.buildComposer();
      if (variant !== "dock") this.root.append(this.header);
      this.root.append(this.scroll, this.queueDock, this.composer);
      if (variant === "helper" && floating) {
        this.root.classList.add("ag-helper-floating");
        const head = el("div", "dock-head");
        const out = el("div", "dock-out");
        const history = el("div", "dock-history");
        history.append(this.scroll, this.queueDock);
        out.append(this.header, history);
        head.append(out);
        const input = el("div", "dock-input");
        this.helperOrb = button("", "dock-orb", (event) => this.modelMenu(event.currentTarget));
        this.helperOrbFx = window.scribeOrb?.create(this.helperOrb, input);
        input.append(this.helperOrb, this.composer, this.sendSlot);
        const bar = el("div", "dock-bar");
        const right = el("div", "dock-bar-right");
        right.append(this.bar);
        bar.append(right);
        this.root.replaceChildren(head, input, bar);
        this.helperBackground = [head, input, bar];
      }
      this.stick = true;
      this.stickAnim = 0;
      this.stickLock = false;
      this.stickY = 0;
      this.stickV = 0;
      this.stickTarget = -1;
      this.queueShown = true;
      this.transcriptThreadId = null;
      this.transcriptHadContent = false;
      this.scroll.addEventListener("scroll", () => {
        this.updateScrollFade();
        if (!(this.stickLock || this.stickAnim)) {
          const dist = this.bottomDist();
          // Pin from distance alone. Coupling this to the dock hiding left the view unpinned
          // one dock-height from the bottom, which is where opening the dock always lands.
          if (dist < STICK_PX) this.stick = true;
          else if (this.queueShown) this.stick = false;
        }
        this.updateQueueDock();
        if (this.helpersBusy) this.renderHelperDock();
      });
      const releaseStick = () => {
        this.stopStickAnim();
        if (this.bottomDist() >= STICK_PX) this.stick = false;
      };
      this.scroll.addEventListener("wheel", releaseStick, { passive: true });
      this.scroll.addEventListener("touchstart", releaseStick, { passive: true });
      this.scroll.addEventListener("pointerdown", releaseStick);
      this.stickRo = new ResizeObserver(() => {
        this.measureUserMessages();
        if (this.stick) this.scrollToEnd();
      });
      this.stickRo.observe(this.transcript);
      this.stickRo.observe(this.queueList);
      // The scroll shrinks while the queue dock opens; stay at the bottom through it.
      this.stickRo.observe(this.scroll);
      this.root.addEventListener("click", (event) => onLinkClick(event));
      this.root.addEventListener("auxclick", (event) => onLinkClick(event));
      this.root.addEventListener("mousedown", preventLinkAutoscroll);
      this.root.addEventListener("contextmenu", (event) => this.contextMenu(event));
    }

    /** Right-click on the chat opens the thread menu at the pointer. Text fields, links, images and selected text keep the browser's menu. */
    contextMenu(event) {
      if (event.defaultPrevented || !this.thread()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest("input, textarea, [contenteditable]:not([contenteditable='false']), a[href], img, iframe, .ag-menu")) return;
      if (String(window.getSelection?.() || "").trim()) return;
      event.preventDefault();
      const x = event.clientX, y = event.clientY;
      this.threadMenu({ isConnected: true, className: "ag-point-anchor", getBoundingClientRect: () => new DOMRect(x, y, 0, 0), closest: (sel) => target.closest(sel) });
    }

    thread() {
      return this.threadId ? S.threads.get(this.threadId) || null : null;
    }

    /** Settings shown in the composer: the thread's, or the draft's. */
    settings() {
      const t = this.thread();
      if (t) return this.pendingFork ? { ...t, ...this.pendingFork.settings } : t;
      const p = prefs();
      const d = this.draft || { scope: { kind: "global", ref: null }, settings: {} };
      const provider = d.settings.provider || (providerAvailable(p.provider) ? p.provider : S.config.providers.find((x) => x.available)?.id || "cursor");
      const scopeKey = d.scope.kind === "global" ? "global" : `${d.scope.kind}:${d.scope.ref}`;
      const cwd =
        d.settings.cwd !== undefined
          ? d.settings.cwd
          : d.scope.kind === "workspace"
            ? d.scope.ref
            : d.scope.kind === "page"
              ? pageWorkspace(d.scope.ref)
              : p.scopeWorkspaces?.[scopeKey] || p.recentWorkspaces?.[0] || null;
      const model = d.settings.model || p.models?.[provider] || "default";
      const choice = modelChoice(provider, model, p);
      const scoped = d.scope.kind === "page" || d.scope.kind === "folder";
      // The custom mode picked for the draft, else the last one picked when the draft names no rung.
      const customId = d.settings.customMode !== undefined ? d.settings.customMode : d.settings.mode || d.settings.approval || scoped ? null : p.customMode;
      const custom = (customId && customModes().find((m) => m.id === customId)) || null;
      // Page and folder threads start on Board, others on the provider's last rung; a custom mode caps it (#719).
      let approval = parseRung(d.settings.approval) || parseRung(custom?.approval) || (scoped ? "board" : approvalFor(provider));
      if (custom && rungRank(approval) > rungRank(custom.base)) approval = custom.base;
      return {
        id: null,
        provider,
        model,
        effort: d.settings.effort !== undefined ? d.settings.effort : choice.effort,
        modelParams: d.settings.modelParams || choice.modelParams,
        mode: accessMode(approval),
        ...(custom ? { custom: { ...custom, max: custom.base } } : {}),
        approval,
        // A custom mode that plans first turns the Plan chip on for the first message (#721).
        planNext: Boolean(custom?.plan),
        web: custom?.off.includes("web") ? "off" : webMode(d.settings.web, webMode(p.web)),
        skills: d.settings.skills || [],
        cwd,
        // Last choice made in this workspace.
        useWorktree: d.settings.useWorktree !== undefined ? d.settings.useWorktree : Boolean(cwd && p.worktrees?.[dirKey(cwd)]),
        scope: d.scope,
        title: "New thread",
        status: "idle",
        stats: { turns: 0, files: 0, added: 0, removed: 0 },
      };
    }

    /** Whether patch moves a tainted thread (#269: it read Trusted only or Restricted pages) to a model the user does not trust. */
    async untrustedSwitch(t, patch) {
      if (!t?.tainted || !(patch.provider || patch.model)) return false;
      const provider = patch.provider || t.provider;
      const model = patch.model || prefs().models?.[provider] || "default";
      if (provider === t.provider && model === t.model) return false;
      const source = provider === "pi" ? model.split("/")[0] : "";
      if (!source.startsWith("src-")) return true;
      const sources = (await api("GET", "/model-sources").catch(() => ({}))).sources || [];
      return !sources.some((s) => s.id === source.slice(4) && s.trusted);
    }

    async updateSettings(patch, checked = false) {
      const t = this.thread();
      if (!checked && (await this.untrustedSwitch(t, patch))) {
        const ok = await app()?.confirm?.("This thread has read Trusted only or Restricted pages. The new model is not trusted and will see that content.", "Switch");
        if (!ok) return;
      }
      if (t && (this.pendingFork || (patch.provider && patch.provider !== t.provider && t.stats.turns > 0))) {
        const pending = this.pendingFork || { settings: {}, archive: false };
        Object.assign(pending.settings, patch);
        if (patch.provider || patch.model) {
          const provider = pending.settings.provider || t.provider;
          const model = patch.model || prefs().models?.[provider] || modelsOf(provider)[0]?.id || "default";
          const choice = modelChoice(provider, model, prefs());
          pending.settings.model = model;
          if (patch.effort === undefined) pending.settings.effort = choice.effort;
          if (patch.modelParams === undefined) pending.settings.modelParams = choice.modelParams;
          if (patch.provider && patch.approval === undefined && !READ_RUNGS.has(this.settings().approval)) pending.settings.approval = approvalFor(provider);
        }
        if (pending.settings.provider === t.provider) {
          this.pendingFork = null;
          return this.updateSettings(pending.settings, true);
        }
        this.pendingFork = pending;
        this.renderComposerBar();
        this.renderHeader();
        return;
      }
      if (!t) {
        this.draft = this.draft || { scope: { kind: "global", ref: null }, settings: {} };
        Object.assign(this.draft.settings, patch);
        const p = prefs();
        if (patch.provider) {
          this.draft.settings.model = patch.model || p.models?.[patch.provider] || modelsOf(patch.provider)[0]?.id || "default";
          if (patch.approval === undefined && !READ_RUNGS.has(this.settings().approval)) this.draft.settings.approval = approvalFor(patch.provider, p);
        }
        if (patch.provider || patch.model) {
          // Each model comes back with the effort and fast setting last picked for it.
          const s = this.settings();
          const choice = modelChoice(s.provider, s.model, p);
          if (patch.effort === undefined) this.draft.settings.effort = choice.effort;
          if (patch.modelParams === undefined) this.draft.settings.modelParams = choice.modelParams;
        }
        await this.rememberDraftPrefs();
        this.renderComposerBar();
        this.renderHeader();
        return;
      }
      try {
        const { thread } = await api("PATCH", `/threads/${encodeURIComponent(t.id)}`, patch);
        S.threads.set(thread.id, thread);
        this.renderComposerBar();
        this.renderHeader();
        loadConfig();
      } catch (err) {
        notice(err.message);
      }
    }

    /** Write this draft's visible settings so the next new thread starts with them. */
    async rememberDraftPrefs() {
      const cur = this.settings();
      try {
        const data = await api("POST", "/prefs/remember", {
          provider: cur.provider,
          model: cur.model,
          effort: cur.effort,
          modelParams: cur.modelParams,
          mode: cur.mode,
          customMode: cur.custom?.id ?? null,
          approval: cur.approval,
          web: cur.web,
          cwd: cur.cwd,
          useWorktree: Boolean(cur.useWorktree),
          scope: cur.scope,
        });
        if (data.prefs) S.config.prefs = data.prefs;
        window.dispatchEvent(new Event("scribe:workspaces-changed"));
      } catch {
        /* the composer still shows the draft's settings */
      }
    }

    setThread(id) {
      if (this.threadId === id && id) return;
      this.audioComposer?.cancel();
      this.closeHelper();
      this.parkComposer();
      this.pendingFork = null;
      this.archiveOnSend = null;
      this.threadId = id;
      if (id) this.draft = null;
      this.expanded.clear();
      this.helpersOpen = false;
      this.loadComposer();
      if (this.variant === "dock") dock.invalidateFeed();
      this.renderAll();
      if (id) {
        const had = S.details.has(id);
        ensureDetail(id).then(() => {
          if (this.threadId === id) {
            this.stick = true;
            if (!had) this.renderAll();
            if (this.variant === "dock") dock.bindFeed();
            const t = S.threads.get(id);
            if (t?.unread && this.visible()) api("POST", `/threads/${encodeURIComponent(id)}/read`).catch(() => undefined);
          }
        });
      }
    }

    /** Show a thread here, and make it the one this view comes back to. */
    openThread(id) {
      if (this.variant === "helper") { this.setThread(id); return; }
      if (this.variant !== "dock") setCurrent(id);
      else dock.remember(id);
      this.setThread(id);
    }

    openHelper(id) {
      if (this.variant === "dock") dock.setExpanded(true);
      if (!this.helperView) {
        this.helperView = new ChatView("helper", this.floating);
        this.helperView.owner = this;
      }
      for (const node of this.helperBackground || [this.header, this.scroll, this.queueDock, this.composer]) node.inert = true;
      (this.helperHost || this.root).append(this.helperView.root);
      this.helperView.setThread(id);
      this.helperView.focus();
    }

    closeHelper() {
      if (!this.helperView?.root.isConnected) return;
      this.helperView.parkComposer();
      this.helperView.root.remove();
      this.helperView.threadId = null;
      for (const node of this.helperBackground || [this.header, this.scroll, this.queueDock, this.composer]) node.inert = false;
      this.focus();
    }

    /** Start a new thread, parking the old composer unless a user action explicitly moves it. */
    startDraft(scope, settings = {}, moveComposer = false) {
      this.audioComposer?.cancel();
      this.closeHelper();
      const content = moveComposer ? this.composerContent() : null;
      if (content) this.emptyComposer();
      this.parkComposer();
      this.pendingFork = null;
      this.archiveOnSend = null;
      this.threadId = null;
      this.draft = { scope, settings: { ...settings } };
      this.draftTab = this.variant === "dock" ? activeTab()?.id || null : null;
      this.loadComposer();
      if (content) this.fillComposer(content);
      this.renderAll();
      if (this.variant === "dock") {
        dock.bindFeed();
        dock.renderTitle();
      }
      setTimeout(() => this.focus(), 0);
    }

    /** Hand this chat to another layout as it is: its thread or unsent draft, and the composer with its files. */
    takeChat() {
      // A creation already in flight belongs to this composer. The receiving layout saves its copy.
      if (this.draft?.saving) this.draft.content = null;
      const snap = {
        threadId: this.threadId,
        draft: this.threadId || !this.draft ? null : { scope: { ...this.draft.scope }, settings: { ...this.draft.settings } },
        composer: this.composerContent(),
        pendingFork: this.pendingFork,
        archiveOnSend: this.archiveOnSend,
      };
      this.emptyComposer();
      this.handedOff = true;
      this.renderContext();
      return snap;
    }

    giveChat(snap) {
      if (snap.threadId) this.setThread(snap.threadId);
      else this.startDraft(snap.draft?.scope || defaultScope(), snap.draft?.settings || {});
      this.handedOff = false;
      this.pendingFork = snap.pendingFork || null;
      this.archiveOnSend = snap.archiveOnSend || null;
      // What setThread loaded is an older copy of the same composer.
      if (snap.composer) this.fillComposer(snap.composer);
      this.renderComposerBar();
      if (this.variant === "dock") {
        dock.remember(snap.threadId || null);
        dock.renderTitle();
      }
    }

    /** What the user has written and not sent, or null when the composer is empty. */
    composerContent() {
      if (!this.input) return null;
      const text = this.input.value;
      if (!text.trim() && !this.attachments.length && !this.mentions.length) return null;
      return { text, mentions: this.mentions.map((c) => ({ ...c })), attachments: this.attachments };
    }

    /** Clear the composer without freeing its files' previews: they went with the content. */
    emptyComposer() {
      if (!this.input) return;
      this.input.value = "";
      this.mentions = [];
      this.attachments = [];
      this.autosize();
    }

    fillComposer(content) {
      this.input.value = content.text || "";
      this.mentions = (content.mentions || []).map((c) => ({ ...c }));
      this.attachments = content.attachments || [];
      this.autosize();
      this.renderContext();
    }

    /** Save while writing, without replacing the input or interrupting its selection. */
    syncComposerDraft() {
      if (this.sending || this.handedOff) return;
      const content = this.composerContent();
      const t = this.thread();
      if (t) {
        if (!content && t.draft && t.stats.turns === 0 && !t.queued && t.status === "idle") {
          // Detach before deleting: its deletion event must not clear a newly typed composer.
          const settings = { ...inheritSettings(this), scope: this.settings().scope };
          if (this.planChips?.has(t.id)) {
            this.planChips.set("", this.planChips.get(t.id));
            this.planChips.delete(t.id);
          }
          this.threadId = null;
          this.draft = { scope: settings.scope, settings: { ...settings } };
          if (S.current === t.id) setCurrent(null);
          if (this.variant === "dock") dock.remember(null);
          S.threads.delete(t.id);
          S.composers.delete(t.id);
          syncThreadDraft(t, null);
          this.renderChrome();
          return;
        }
        syncThreadDraft(t, content);
        return;
      }
      const d = this.draft;
      if (this.threadId || !d) return;
      d.content = content;
      if (!content || d.saving) return;
      const settings = this.settings();
      let savedSettings = JSON.stringify({ ...d.settings, scope: d.scope });
      d.saving = saveDraftThread(settings, content, this.variant === "dock" ? this.draftTab : null).then(async (thread) => {
        if (!thread) return;
        // Keep settings chosen during creation, even if this composer has since been parked.
        while (savedSettings !== JSON.stringify({ ...d.settings, scope: d.scope })) {
          const patch = { ...d.settings, scope: d.scope };
          savedSettings = JSON.stringify(patch);
          try {
            ({ thread } = await api("PATCH", `/threads/${encodeURIComponent(thread.id)}`, patch));
            S.threads.set(thread.id, thread);
          } catch (err) { notice(err.message); break; }
        }
        const current = this.draft === d && !this.threadId && !this.handedOff;
        if (current) {
          if (this.planChips?.has("")) {
            this.planChips.set(thread.id, this.planChips.get(""));
            this.planChips.delete("");
          }
          this.threadId = thread.id;
          this.draft = null;
          S.composers.delete(thread.id);
          S.details.set(thread.id, { items: [], byId: new Map(), turns: new Map() });
          if (this.variant === "dock") dock.remember(thread.id);
          else setCurrent(thread.id);
          this.syncComposerDraft();
          this.renderChrome();
        } else {
          if (d.content) S.composers.set(thread.id, d.content);
          else S.composers.delete(thread.id);
          syncThreadDraft(thread, d.content);
        }
      }).finally(() => { delete d.saving; });
    }

    /**
     * Keep what is being written before this view shows something else: on its thread, or for an
     * unsent new thread, as a draft thread the list marks with a pen.
     */
    parkComposer() {
      this.audioComposer?.cancel();
      if (this.handedOff) {
        this.handedOff = false;
        return;
      }
      const content = this.composerContent();
      this.emptyComposer();
      const t = this.thread();
      if (t) {
        if (content) S.composers.set(t.id, content);
        else S.composers.delete(t.id);
        syncThreadDraft(t, content);
      } else if (!this.threadId && this.draft) {
        if (this.draft.saving) this.draft.content = content;
        else if (content) void saveDraftThread(this.settings(), content, this.variant === "dock" ? this.draftTab : null);
      }
    }

    /** Show the thread's unsent composer: the one left in this window, else the text saved on the thread. */
    loadComposer() {
      if (!this.input) return;
      const t = this.thread();
      const kept = t ? S.composers.get(t.id) : null;
      if (kept) S.composers.delete(t.id);
      this.fillComposer(kept || (t?.draft ? { text: t.draft.text, mentions: t.draft.context || [] } : {}));
    }

    visible() {
      // A closed sidebar is only clipped to no width.
      if (this.variant === "side" && !S.sideOpen) return false;
      return this.root.isConnected && this.root.offsetParent !== null;
    }

    /**
     * Whether this view's transcript is on screen. A hidden one is not drawn: it is marked stale and drawn once
     * when it is shown (wake). The collapsed floating chat shows its step feed instead, and the full window
     * covers the sidebar and the floating chat.
     */
    shown() {
      if (!this.root.isConnected) return false;
      switch (this.variant) {
        case "helper":
          return Boolean(this.owner?.shown());
        case "side":
          return S.sideOpen && !S.fullOpen;
        case "dock":
          return S.dockShown && S.dockExpanded && !S.fullOpen;
        default:
          return S.fullOpen;
      }
    }

    /** Draw the transcript if it changed while hidden and is on screen now. */
    wake() {
      if (this.stale && this.shown()) this.renderTranscript();
      if (this.helperView?.root.isConnected) this.helperView.wake();
    }

    focus() {
      this.input?.focus({ preventScroll: true });
    }

    /* ----- rendering ----- */

    renderAll() {
      this.renderHeader();
      this.renderTranscript();
      this.renderHelperDock();
      this.renderTaskDock();
      this.renderScheduleDock();
      this.renderComposerBar();
      this.renderContext();
    }

    /** renderAll but the transcript. */
    renderChrome() {
      this.renderHeader();
      this.renderHelperDock();
      this.renderTaskDock();
      this.renderScheduleDock();
      this.renderComposerBar();
      this.renderContext();
    }

    renderHeader() {
      if (this.variant === "dock") return;
      const t = this.thread();
      const helper = this.variant === "helper" || !!t?.helperOf;
      const s = this.settings();
      if (this.helperOrb) {
        this.helperOrbFx?.setProvider(s.provider);
        this.helperOrb.setAttribute("aria-label", `Model: ${modelLabel(s.provider, s.model)}`);
      }
      // The find bar (#1097) stays in place, so its field keeps focus while the header redraws.
      for (const node of [...this.header.childNodes]) if (node !== this.find?.bar) node.remove();
      const top = el("div", "ag-thead-top");
      if (this.variant === "side") {
        top.append(
          button(icon("list"), `ag-icon-btn${sidebar.listOpen ? " on" : ""}`, () => sidebar.toggleList(), "Threads", false)
        );
      }
      const title = el("div", "ag-title", t ? t.title : "New thread");
      title.dataset.tooltip = t && !helper ? "Double-click to rename" : "";
      if (t && !helper) title.addEventListener("dblclick", () => this.rename(title));
      top.append(title);
      const acts = el("div", "ag-thead-actions");
      if (!helper && s.cwd && s.mode !== "board") {
        const onBranch = openWorktree(t);
        // Shown for git or svn working copies only, named after the one in use.
        const vcs = onBranch ? "git" : vcsKnown(s.cwd);
        if (vcs === undefined) {
          const cwd = s.cwd;
          vcsOf(cwd).then(() => { if (this.settings()?.cwd === cwd) this.renderHeader(); });
        } else if (vcs) {
          acts.append(button(icon("git"), "ag-icon-btn", () => openDiff({ kind: "git", threadId: t?.id, ...(onBranch ? {} : { cwd: s.cwd }) }), onBranch ? `Changes on ${onBranch.branch}` : vcs === "svn" ? "SVN working copy changes" : "Git working tree changes"));
        }
      }
      if (t) {
        const use = browserBtnState(S.browsers.get(t.id));
        const brow = button(icon("browser"), `ag-icon-btn${use ? ` ag-browser-${use}` : ""}`, () => void openBrowserView(t.id), "Browser view");
        acts.append(brow);
        if (S.browsers.has(t.id)) bindHoverTip(brow, () => browserPreviewTip(t.id), { width: 320 });
        scheduleBrowserGlow();
      }
      if (t) acts.append(button(icon("more"), "ag-icon-btn", (event) => this.threadMenu(event.currentTarget), "Thread actions"));
      if (!helper) {
        const settingsButton = button(icon("gear"), "ag-icon-btn", () => agentSettings.open(), "Agent settings (Ctrl+Shift+,)");
        settingsButton.setAttribute("aria-description", "Agent settings (Ctrl+Shift+,)");
        acts.append(settingsButton);
        acts.append(button(icon("plus"), "ag-icon-btn", () => newThread(this), "New thread (Ctrl+Shift+K)"));
      }
      if (!SOLO && window.scribePopout?.supported && (this.variant === "side" || this.variant === "full")) {
        acts.append(button(icon("popout"), "ag-icon-btn", () => popOutChat(), "Open as a window"));
      }
      if (this.variant === "side") {
        acts.append(button(icon("expand"), "ag-icon-btn", () => enterFull("side"), "Full window (Ctrl+Shift+L)"));
        acts.append(button(icon("close"), "ag-icon-btn", () => sidebar.setOpen(false), window.scribeKeymap.tip("Close", "agent-side"), false));
      } else if (this.variant === "full" && CHAT) {
        acts.append(button(icon("collapse"), "ag-icon-btn", () => returnChatToMain(), "Back to the main window", false));
      } else if (this.variant === "full") {
        acts.append(button(icon("collapse"), "ag-icon-btn", () => leaveFull(), "Back to Scribe (Esc)", false));
      } else if (this.variant === "helper") {
        acts.append(button(icon("close"), "ag-icon-btn", () => this.owner.closeHelper(), "Close helper and return to parent chat", false));
      }
      top.append(acts);
      this.header.append(top);
      const meta = el("div", "ag-thead-meta");
      const scope = button("", "ag-scope-chip", (event) => this.scopeMenu(event.currentTarget), SCOPE_CHIP_TITLE);
      fillScopeDisplay(scope, s.scope, t ? workspaceDir(t) : s.cwd);
      meta.append(scope);
      const changes = this.threadChangesButton();
      if (changes) meta.append(changes);
      this.header.append(meta);
    }

    threadChangesButton() {
      const t = this.thread();
      if (!t?.stats.files) return null;
      const ch = button("", "ag-stat-chip", () => openDiff({ kind: "thread", threadId: t.id }), "Files changed in this thread");
      ch.append(icon("diff"), el("span", null, `${t.stats.files} file${t.stats.files === 1 ? "" : "s"}`), R.counts(t.stats.added, t.stats.removed));
      return ch;
    }

    rename(titleEl) {
      const t = this.thread();
      if (!t) return;
      const input = el("input", "ag-rename");
      input.value = t.title;
      titleEl.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        if (save && input.value.trim() && input.value.trim() !== t.title) {
          await api("PATCH", `/threads/${encodeURIComponent(t.id)}`, { title: input.value.trim() }).catch((err) => notice(err.message));
        }
        this.renderHeader();
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") {
          event.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
    }

    /**
     * Two picks in one menu: the app scope (page, folder, global, or none) and the workspace (a folder,
     * or none). A click picks one and keeps the menu open for the other; a double click also closes it.
     */
    scopeMenu(anchor) {
      const s = this.settings();
      const tab = activeTab();
      const app_ = (scope, rest) => ({ group: "app", keep: true, checked: sameScope(s.scope, scope), run: () => this.setScope(scope), ...rest });
      const items = [{ header: "Scribe access" }];
      if (tab) items.push(app_({ kind: "page", ref: tab.id }, { label: tab.title, detail: "This page", icon: "page" }));
      if (tab?.folderId) items.push(app_({ kind: "folder", ref: tab.folderId }, { label: folderPath(tab.folderId), detail: "This page's folder", icon: "folder" }));
      // A page or folder thread opened elsewhere keeps its own scope in the list.
      if ((s.scope.kind === "page" && s.scope.ref !== tab?.id) || (s.scope.kind === "folder" && s.scope.ref !== tab?.folderId)) {
        const sc = scopeLabel(s.scope);
        items.push(app_({ ...s.scope }, { label: sc.text, detail: s.scope.kind === "page" ? "Its page" : "Its folder", icon: sc.icon }));
      }
      items.push(app_({ kind: "global", ref: null }, { label: "Global", detail: "All pages, not tied to one", icon: "globe" }));
      items.push(app_({ kind: "workspace", ref: s.cwd || null }, { label: "None", detail: "No Scribe pages", icon: "close", checked: s.scope.kind === "workspace" }));
      items.push({ header: "Workspace" });
      const currentWs = s.cwd || null;
      for (const dir of recentWorkspaceDirs(currentWs)) {
        items.push({
          group: "ws",
          keep: true,
          label: R.basename(dir),
          detail: dir,
          icon: "box",
          checked: Boolean(currentWs && dirKey(dir) === dirKey(currentWs)),
          run: () => this.setWorkspace(dir),
        });
      }
      items.push({
        label: "Another workspace…",
        detail: "Browse or pick a folder with threads",
        icon: "folder",
        run: () => this.pickOtherWorkspace(),
      });
      items.push({ group: "ws", keep: true, label: "None", detail: "No files or shell", icon: "close", checked: !currentWs, run: () => this.setWorkspace(null) });
      if (s.scope.kind === "page" && s.scope.ref !== tab?.id && s.scope.ref) {
        items.push({ separator: true }, { label: "Open its page", icon: "page", run: () => app()?.openLink(s.scope.ref) });
      }
      openMenu(anchor, items, { width: 280 });
    }

    /** App scope. None is stored as a workspace scope (a thread only tied to its workspace, or to nothing). */
    async setScope(scope) {
      const cur = this.settings();
      if (scope.kind === "workspace") scope = { kind: "workspace", ref: cur.cwd || null };
      if (sameScope(cur.scope, scope)) return;
      const t = this.thread();
      if (!t) {
        this.draft = Object.assign(this.draft || { settings: {} }, { scope });
        this.renderAll();
        if (this.variant === "dock") dock.renderTitle();
        return;
      }
      await this.updateSettings({ scope });
    }

    async applyLocalSlash(name) {
      if (name === "plan") {
        this.setPlan(true);
        return;
      }
      if (name === "clear") {
        newThread(this, true);
        return;
      }
      const webCommand = LOCAL_SLASH.find((c) => c.name === name && c.web);
      if (webCommand) {
        await this.updateSettings({ web: webCommand.web });
        return;
      }
      const tab = activeTab();
      if (name === "here") {
        if (!tab) {
          notice("Open a page first");
          return;
        }
        await this.setScope({ kind: "page", ref: tab.id });
        return;
      }
      if (name === "folder") {
        if (!tab?.folderId) {
          notice(tab ? "This page is not in a folder" : "Open a page first");
          return;
        }
        await this.setScope({ kind: "folder", ref: tab.folderId });
        return;
      }
      if (name === "workspace") {
        await this.pickOtherWorkspace();
        return;
      }
      if (name === "global") {
        await this.setScope({ kind: "global", ref: null });
      }
    }

    /** The thread's workspace folder, or null for none. A thread with no app scope keeps its scope's ref in step. */
    async setWorkspace(dir) {
      dir = dir || null;
      const cur = this.settings();
      if (dirKey(cur.cwd) === dirKey(dir)) return;
      const scope = cur.scope.kind === "workspace" ? { kind: "workspace", ref: dir } : cur.scope;
      // Code and Plan keep their mode with no workspace: the agent starts in a scratch folder (#273).
      const t = this.thread();
      if (!t) {
        this.draft = Object.assign(this.draft || {}, { scope, settings: { ...(this.draft?.settings || {}), cwd: dir } });
        this.renderAll();
        if (this.variant === "dock") dock.renderTitle();
        if (dir) await this.rememberDraftPrefs();
        return;
      }
      const wt = openWorktree(t);
      if (wt) {
        if (t.status === "running") {
          notice("Stop the running turn before changing the workspace.");
          return;
        }
        const warning = `Change workspace to ${dir || "none"}? This discards uncommitted changes, deletes branch ${wt.branch}, and removes its worktree folder. Other threads sharing this worktree return to the main checkout.`;
        if (!(await app().confirm(warning, "Discard and change workspace"))) return;
        try {
          const res = await api("POST", `/threads/${encodeURIComponent(t.id)}/worktree`, { action: "discard" });
          notice(res.message);
        } catch (err) {
          notice(err.message);
          return;
        }
      }
      await this.updateSettings({ scope, cwd: dir });
    }

    async pickOtherWorkspace() {
      const dir = await pickWorkspace(homeDir(this.settings()));
      if (dir) await this.setWorkspace(dir);
      this.focus();
    }

    /** Turn a new git worktree on or off for this thread, before its first message. Remembered per workspace. */
    async setWorktree(on) {
      const s = this.settings();
      if (s.cwd && !this.thread()) {
        // Existing threads remember it on the server when patched.
        const p = prefs();
        p.worktrees = { ...(p.worktrees || {}), [dirKey(s.cwd)]: on };
        api("PUT", "/prefs", { worktrees: p.worktrees }).catch(() => undefined);
      }
      await this.updateSettings({ useWorktree: on });
    }

    worktreeMenu(anchor) {
      const t = this.thread();
      const wt = openWorktree(t);
      if (!wt) return;
      const state = [wt.ahead ? `${wt.ahead} commit${wt.ahead === 1 ? "" : "s"}` : "No commits yet", wt.dirty ? "uncommitted changes" : ""].filter(Boolean).join(", ");
      openMenu(
        anchor,
        [
          { header: wt.branch },
          { label: "Changes on this branch", detail: state, icon: "diff", run: () => openDiff({ kind: "git", threadId: t.id }) },
          { label: "Copy worktree path", detail: wt.path, icon: "folder", run: () => navigator.clipboard?.writeText(wt.path) },
          { label: "Preview UI", detail: "This worktree’s public/ on its own origin, without the board’s data", icon: "globe", run: () => window.open(`/preview/${encodeURIComponent(t.id)}/`, "_blank", "noopener") },
          { separator: true },
          {
            label: wt.base ? `Merge into ${wt.base}` : "Merge",
            detail: wt.base ? "In the main checkout, then remove the worktree" : "Into the main checkout's branch, if it holds this branch's starting commit",
            icon: "git",
            disabled: t.status !== "idle",
            run: () => this.finishWorktree("merge"),
          },
          { label: "Leave branch", detail: "Keep the work on the branch, remove the folder", disabled: t.status !== "idle", run: () => this.finishWorktree("leave") },
          { label: "Discard worktree…", detail: "Delete the branch and all its changes", danger: true, disabled: t.status !== "idle", run: () => this.finishWorktree("discard") },
        ],
        { width: 300 }
      );
    }

    /** What the user granted the thread while it ran (web requests, thread access); picking one takes it back. */
    permissionsMenu(anchor) {
      const t = this.thread();
      if (!t?.grants?.length) return;
      const row = (g) => ({
        label: g.label,
        detail: "Remove",
        icon: g.kind === "web" ? "globe" : g.kind === "helpers" ? "task" : g.kind === "pages" ? "page" : g.kind === "tools" ? "folder" : "shield",
        run: () =>
          api("PATCH", `/threads/${encodeURIComponent(t.id)}`, { revokeGrant: g.key })
            .then(() => notice(`Removed: ${g.label}`))
            .catch((e) => notice(e.message)),
      });
      const web = t.grants.filter((g) => g.kind === "web");
      const threads = t.grants.filter((g) => g.kind === "threads");
      const helpers = t.grants.filter((g) => g.kind === "helpers");
      const pages = t.grants.filter((g) => g.kind === "pages");
      const plugins=t.grants.filter(g=>g.kind==="plugins");
      const tools = t.grants.filter((g) => g.kind === "tools");
      openMenu(
        anchor,
        [
          ...(tools.length ? [{ header: "Files and commands" }, ...tools.map(row)] : []),
          ...(web.length ? [{ header: "Web access" }, ...web.map(row)] : []),
          ...(threads.length ? [{ header: "Can read other threads" }, ...threads.map(row)] : []),
          ...(pages.length ? [{ header: "Pages outside its Scribe access" }, ...pages.map(row)] : []),
          ...(helpers.length ? [{ header: "Helper agents" }, ...helpers.map(row)] : []),
          ...(plugins.length?[{header:"Plugin methods"},...plugins.map(row)]:[]),
        ],
        { width: 320 }
      );
    }

    async finishWorktree(how) {
      const t = this.thread();
      const wt = openWorktree(t);
      if (wt) await finishThreadWorktree(t.id, wt, how);
    }

    threadMenu(anchor) {
      const t = this.thread();
      if (!t) return;
      const helper = this.variant === "helper" || !!t.helperOf;
      openMenu(anchor, [
        ...(!helper ? [
          { label: "Rename", run: () => { const ti = this.header.querySelector(".ag-title"); if (ti) this.rename(ti); } },
          { label: t.pinned ? "Unpin" : "Pin", run: () => api("PATCH", `/threads/${t.id}`, { pinned: !t.pinned }).catch((e) => notice(e.message)) },
        ] : []),
        { label: t.archived ? "Unarchive" : "Archive", run: () => archiveThread(t) },
        ...(!helper && t.stats.turns ? [{ label: "Fork thread", detail: "Continue in a new thread", run: () => forkThread(t, (id) => this.openThread(id)) }] : []),
        { label: "Changes in this thread", icon: "diff", run: () => openDiff({ kind: "thread", threadId: t.id }) },
        ...(openWorktree(t) ? [{ label: "Worktree…", detail: openWorktree(t).branch, icon: "git", run: () => this.worktreeMenu(anchor) }] : []),
        // Only worth a row once there are hooks to turn off; a thread that has them off can always turn them back on.
        ...(hookRules().some((rule) => rule.enabled) || t.hooksOff
          ? [{ label: t.hooksOff ? "Turn detection on" : "Turn detection off", detail: t.hooksOff ? "Hooks ignore this thread" : "Hooks watch this thread", icon: "shield", run: () => api("PATCH", `/threads/${t.id}`, { hooksOff: !t.hooksOff }).catch((e) => notice(e.message)) }]
          : []),
        ...(t.grants?.length ? [{ label: "Permissions…", detail: `${t.grants.length} granted`, icon: "shield", run: () => this.permissionsMenu(anchor) }] : []),
        { label: "Copy thread id", detail: t.id, icon: "copy", run: () => navigator.clipboard?.writeText(t.id) },
        ...(t.nativeId ? [{ label: "Copy session id", detail: t.nativeId, run: () => navigator.clipboard?.writeText(t.nativeId) }] : []),
        { separator: true },
        {
          label: "Delete thread",
          danger: true,
          run: () => deleteThread(t),
        },
      ]);
    }

    groups(detail) {
      const groups = [];
      const byTurn = new Map();
      for (const item of detail.items) {
        const key = itemGroupKey(item);
        let g = byTurn.get(key);
        if (!g) {
          g = { key, turn: item.turnId ? detail.turns.get(item.turnId) || null : null, items: [] };
          byTurn.set(key, g);
          groups.push(g);
        }
        g.items.push(item);
      }
      // Queued messages always sit at the end.
      const pending = byTurn.get("pending");
      if (pending) {
        groups.splice(groups.indexOf(pending), 1);
        groups.push(pending);
      }
      return groups;
    }

    renderTranscript() {
      if (!this.shown()) {
        this.stale = true;
        this.dirtyTurns.clear();
        return;
      }
      this.stale = false;
      const id = this.threadId;
      const keepPlace = this.transcriptThreadId === id && this.transcriptHadContent && !this.stick;
      const savedTop = keepPlace ? this.scroll.scrollTop : 0;
      this.itemNodes.clear();
      this.groupFills.clear();
      this.transcript.replaceChildren();
      this.queueList.replaceChildren();
      this.queueShown = true;
      const t = this.thread();
      if (!t) {
        this.transcript.append(this.emptyState());
        this.transcriptThreadId = id;
        this.transcriptHadContent = false;
        return;
      }
      const detail = S.details.get(t.id);
      if (!detail) {
        this.transcript.append(el("div", "ag-loading", "Loading…"));
        this.transcriptThreadId = id;
        this.transcriptHadContent = false;
        return;
      }
      if (!detail.items.length) {
        this.transcript.append(this.emptyState());
        this.transcriptThreadId = id;
        this.transcriptHadContent = false;
        return;
      }
      if (this.variant === "dock") {
        const sc = scopeLabel(t.scope);
        const mark = el("div", "ag-scope-mark");
        if (t.scope.kind === "global") mark.append(icon(sc.icon), el("span", null, "Global thread"));
        else if (t.scope.kind === "workspace" && !t.scope.ref) mark.append(icon(sc.icon), el("span", null, "Thread with no scope"));
        else mark.append(icon(sc.icon), el("span", null, `${SCOPE_KIND[t.scope.kind] || "Global"} thread · `), el("b", null, sc.text));
        const dir = workspaceDir(t);
        if (dir && t.scope.kind !== "workspace") {
          mark.append(el("span", "ag-scope-sep", "·"), icon("box"), el("b", null, R.basename(dir) || dir));
        }
        this.transcript.append(mark);
      }
      for (const group of this.groups(detail)) {
        this.groupHost(group.key).append(this.renderGroup(group));
      }
      this.adoptItemNodes(this.transcript);
      this.adoptItemNodes(this.queueList);
      this.markLatest();
      this.measureUserMessages();
      this.updateQueueDock();
      this.transcriptThreadId = id;
      this.transcriptHadContent = true;
      if (keepPlace) this.scroll.scrollTop = savedTop;
      else this.scrollToEnd(true);
    }

    /** Queued messages render into the dock below the scroll; every other turn into the transcript. */
    groupHost(key) {
      return key === "pending" ? this.queueList : this.transcript;
    }

    emptyState() {
      const s = this.settings();
      const box = el("div", "ag-empty");
      const star = el("span", "ag-empty-star");
      star.append(icon("sparkle", "ag-empty-ico"));
      // One shader star per view, moved into each new empty state.
      if (this.starFx === undefined) this.starFx = window.scribeStarFx?.create() || null;
      this.starFx?.mount(star);
      box.append(star);
      box.append(el("div", "ag-empty-title", this.variant === "dock" ? "Ask about this page" : "New thread"));
      const meta = el("div", "ag-empty-meta");
      fillScopeDisplay(meta, s.scope, this.thread() ? workspaceDir(this.thread()) : s.cwd);
      box.append(meta);
      if (this.variant !== "dock" && !this.thread() && sharedPrefs().getItem(LS.presets) !== "0") box.append(this.presetList(s));
      if (sharedPrefs().getItem(LS.tips) === "0") return box;
      const tips =
        s.mode === "board"
          ? ["Summarize this page", "Add a table of the key points", "Find related pages in the Library"]
          : ["Explain how this project is structured", "Find and fix the failing test", "Review my uncommitted changes"];
      const list = el("div", "ag-tips");
      for (const tip of tips) {
        list.append(
          button(tip, "ag-tip", () => {
            this.input.value = tip;
            this.autosize();
            this.focus();
          })
        );
      }
      box.append(list);
      return box;
    }

    /**
     * Quick settings for a new thread: the page in front on Board, or a workspace on Auto review.
     * A pick changes the draft in place, so what is already written stays.
     */
    presetList(s) {
      const list = el("div", "ag-presets");
      const row = (ico, title, detail, tip, on, scope, settings) => {
        const b = button(null, `ag-preset${on ? " on" : ""}`, () => {
          this.draft = { scope, settings: { ...(this.draft?.settings || {}), ...settings } };
          this.renderAll();
          if (this.variant === "dock") dock.renderTitle();
          this.focus();
        }, tip);
        b.append(icon(ico), el("b", null, title), el("span", "ag-preset-detail", detail));
        b.setAttribute("aria-pressed", String(on));
        list.append(b);
      };
      const tab = activeTab();
      if (tab) {
        const scope = { kind: "page", ref: tab.id };
        const on = sameScope(s.scope, scope) && s.approval === PAGE_PRESET.approval && s.web === PAGE_PRESET.web;
        row("page", tab.title, "Board · full web", "This page: Board (reads files, changes pages), full web access, scoped to this page", on, scope, PAGE_PRESET);
      }
      const dirs = presetWorkspaces();
      if (dirs.length) list.append(el("div", "ag-preset-sep", "Workspaces"));
      for (const dir of dirs) {
        const on =
          s.scope.kind === "global" &&
          dirKey(s.cwd) === dirKey(dir) &&
          !s.useWorktree &&
          Object.keys(WORKSPACE_PRESET).every((key) => key === "useWorktree" || s[key] === WORKSPACE_PRESET[key]);
        row("box", R.basename(dir) || dir, "Auto review", `Auto review, limited web, no worktree\n${dir}`, on, { kind: "global", ref: null }, { ...WORKSPACE_PRESET, cwd: dir });
      }
      return list;
    }

    renderGroup(group) {
      const wrap = el("div", "ag-turn");
      wrap.dataset.turn = group.key;
      // A message steered into the turn stays where the agent read it, among the steps.
      const opens = (it) => it.kind === "user" && it.steer !== "folded";
      const users = group.items.filter(opens);
      for (const user of users) wrap.append(this.renderUser(user, !group.turn && !user.dropped));
      const body = el("div", "ag-turn-body");
      const rest = group.items.filter((it) => !opens(it));
      const answers = rest.filter((it) => it.kind === "text" && !it.parentToolId);
      const lastAnswer = answers[answers.length - 1];
      const byParent = new Map();
      for (const it of rest) {
        if (it.parentToolId) {
          const list = byParent.get(it.parentToolId) || [];
          list.push(it);
          byParent.set(it.parentToolId, list);
        }
      }
      // Consecutive steps (reasoning, tools) hang on a rail of dots.
      const railed = true;
      let rail = null;
      const put = (node) => {
        const step = railed && !node.classList.contains("ag-helper-call") && (node.classList.contains("ag-reason") || node.classList.contains("ag-tool") || node.classList.contains("ag-group"));
        if (!step) {
          rail = null;
          body.append(node);
          return;
        }
        if (!rail) {
          rail = el("div", "ag-rail");
          body.append(rail);
        }
        rail.append(node);
      };
      let explore = [];
      const flush = () => {
        if (!explore.length) return;
        put(explore.length === 1 ? this.itemNode(explore[0], byParent, group.key, () => this.renderTool(explore[0], byParent)) : this.renderExplore(explore, byParent, group.key));
        explore = [];
      };
      for (const it of rest) {
        if (it.parentToolId) continue;
        // The todos card already shows todo updates.
        if (it.kind === "tool" && it.tool === "todo") continue;
        if (it.kind === "tool" && EXPLORE.has(it.tool) && it.status !== "error") {
          explore.push(it);
          continue;
        }
        flush();
        const node = this.itemNode(it, byParent, group.key, () => this.renderItem(it, byParent, group.turn));
        if (node) {
          if (it.kind === "text" && it !== lastAnswer) node.classList.add("ag-answer-earlier");
          put(node);
        }
      }
      flush();
      if (railed) {
        const rails = body.querySelectorAll(":scope > .ag-rail");
        rails[rails.length - 1]?.lastElementChild?.classList.add("ag-step-last");
        if (this.turnIsLive(group.key)) wrap.classList.add("running");
        // Earlier turns fold their steps and earlier answers into one expandable summary.
        if ((rails.length || answers.length > 1) && group.turn) {
          const key = `s:${group.key}`;
          wrap.classList.toggle("open", this.expanded.has(key));
          // Through closest(): the button can end up in the turn already in the page (dom-sync.js).
          const sum = button("", "ag-sum", (event) => this.toggle(key, event.currentTarget.closest(".ag-turn")), "Show the steps", false);
          sum.append(...this.stepSummary(group), icon("chevron", "ag-ico ag-chev"));
          body.prepend(sum);
        }
      }
      if (body.childElementCount) wrap.append(body);
      if (group.turn) wrap.append(this.renderTurnFooter(group.turn, group.items));
      return wrap;
    }

    /**
     * A step for a turn being drawn again: a stand-in for the node already in the page when nothing it shows
     * changed (scribeKeep), so the step keeps its hover, selection, animations and what was typed in it.
     */
    itemNode(it, byParent, groupKey, build) {
      // Helper calls also show their helper's thread, and a message its place in the queue.
      if (it.kind === "user" || (it.kind === "tool" && helperCall(it))) return build();
      const sig = itemSig(it, byParent);
      const had = this.itemNodes.get(it.id);
      if (had?.sig === sig && had.node.isConnected && had.node.closest(".ag-turn")?.dataset.turn === groupKey && this.root.contains(had.node)) {
        const stub = window.scribeKeep(had.node);
        stub.classList.remove(...PLACE_CLASSES);
        return stub;
      }
      const node = build();
      if (node) {
        // scribeKeep requires a keyed node; some renderers (notices, todos) do not set one themselves.
        node.dataset.itemId = it.id;
        this.itemNodes.set(it.id, { sig, node });
      }
      return node;
    }

    /** After a turn is drawn: the cache points at the steps in the page, which may be earlier copies dom-sync kept. */
    adoptItemNodes(root) {
      for (const node of root.querySelectorAll("[data-item-id]")) {
        const had = this.itemNodes.get(node.dataset.itemId);
        if (had) had.node = node;
      }
    }

    /** "Read 2 files · edited agent.css +8 −6 · 6s" for a turn whose steps are folded away. */
    stepSummary(group) {
      const tools = group.items.filter((it) => it.kind === "tool" && !it.parentToolId);
      const count = (tool) => tools.filter((it) => it.tool === tool).length;
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      const parts = [];
      const reads = count("read");
      const searches = count("search");
      const commands = count("execute");
      const thoughts = group.items.filter((it) => it.kind === "reasoning").length;
      if (reads) parts.push(`read ${plural(reads, "file", "files")}`);
      if (searches) parts.push(plural(searches, "search", "searches"));
      if (commands) parts.push(`ran ${plural(commands, "command", "commands")}`);
      const files = group.turn?.files || [];
      const out = [];
      const push = (node) => {
        if (out.length) out.push(el("span", "ag-sum-sep", "·"));
        out.push(node);
      };
      for (const p of parts) push(el("span", null, p));
      if (files.length) {
        const edit = el("span", "ag-sum-edit");
        edit.append(el("span", null, "edited "), el("span", "ag-fname", files.length === 1 ? R.basename(files[0].path) : `${files.length} files`));
        edit.append(R.counts(files.reduce((a, f) => a + (f.added || 0), 0), files.reduce((a, f) => a + (f.removed || 0), 0)));
        push(edit);
      } else if (!parts.length) {
        push(el("span", null, thoughts ? "thought it through" : plural(tools.length, "step", "steps")));
      }
      const turn = group.turn;
      if (turn?.endedAt) {
        push(el("span", null, R.duration(turn.endedAt - turn.startedAt)));
        push(finishStamp(turn.endedAt));
      }
      const first = out[0];
      if (first?.firstChild?.nodeType === Node.TEXT_NODE) first.textContent = first.textContent.charAt(0).toUpperCase() + first.textContent.slice(1);
      else if (first?.firstElementChild) first.firstElementChild.textContent = "Edited ";
      return out;
    }

    /** Every turn but the latest folds its steps; this marks that one after each render. */
    markLatest() {
      const turns = [...this.transcript.querySelectorAll(".ag-turn")].filter((n) => !/^(pending|dropped|note)/.test(n.dataset.turn));
      const last = turns[turns.length - 1];
      for (const n of turns) {
        n.classList.toggle("latest", n === last);
        if (n !== last) n.classList.remove("running");
      }
      // The current-step dot is orange while this turn is live, green once it is not.
      if (last) last.classList.toggle("running", this.turnIsLive(last.dataset.turn));
    }

    /** Orange last-step glow: this turn is still running, or the thread is busy and the turn object has not arrived yet. */
    turnIsLive(turnId) {
      if (!turnId || /^(pending|dropped|note)/.test(turnId)) return false;
      const turn = S.details.get(this.threadId)?.turns.get(turnId);
      if (turn) return turn.status === "running";
      const t = this.thread();
      return Boolean(t && (t.status === "running" || t.status === "waiting"));
    }

    /** Measure rendered height so wrapped paragraphs fold just like multiline messages. */
    measureUserMessages() {
      for (const root of [this.transcript, this.queueList]) {
        for (const content of root.querySelectorAll(".ag-user-content")) {
          const text = content.querySelector(".ag-user-text");
          if (!text.clientWidth) continue;
          const limit = parseFloat(getComputedStyle(text).fontSize) * 16;
          content.classList.toggle("long", text.scrollHeight > limit + 1);
        }
      }
    }

    renderUser(item, queued) {
      const row = el("div", `ag-user${queued ? " queued" : ""}`);
      row.dataset.itemId = item.id;
      const bubble = el("div", "ag-user-bubble");
      if (item.plan || item.context?.length || item.images?.length || item.files?.length) {
        const chips = el("div", "ag-chips");
        if (item.plan) {
          // Sent as a plan turn (#721).
          const chip = el("span", "ag-chip small");
          chip.append(icon("todo"), el("span", null, "Plan"));
          chips.append(chip);
        }
        for (const c of item.context || []) {
          const chip = el("span", "ag-chip small");
          chip.dataset.tooltip = chipTitle(c);
          chip.append(icon(chipIcon(c)), el("span", null, chipLabel(c)));
          chips.append(chip);
        }
        const sent = [...(item.images || []), ...(item.files || [])];
        const previews = sent.filter((f) => f.id).map((f) => ({ ...f, url: sentFileUrl(item.threadId, f.id) }));
        for (const file of sent) {
          if (!file.id) {
            // Sent before files were kept: only the name is known.
            const chip = el("span", "ag-chip small");
            chip.append(icon(file.mimeType?.startsWith("image/") ? "image" : "read"), el("span", null, file.name));
            chips.append(chip);
            continue;
          }
          const at = previews.findIndex((f) => f.id === file.id);
          chips.append(fileChip(previews[at], () => window.scribePreview?.open(previews, at)));
        }
        bubble.append(chips);
      }
      const expandedKey = `user:${item.id}`;
      const content = el("div", `ag-user-content${this.expanded.has(expandedKey) ? " expanded" : ""}`);
      const text = el("div", "ag-user-text", item.text);
      const toggle = el("span", "ag-user-expand", this.expanded.has(expandedKey) ? "Show less" : "Click to expand");
      toggle.setAttribute("role", "button");
      toggle.tabIndex = 0;
      const toggleExpanded = () => {
        const expanded = !content.classList.contains("expanded");
        content.classList.toggle("expanded", expanded);
        if (expanded) this.expanded.add(expandedKey);
        else this.expanded.delete(expandedKey);
        toggle.textContent = expanded ? "Show less" : "Click to expand";
        toggle.setAttribute("aria-expanded", String(expanded));
      };
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleExpanded();
      });
      toggle.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggleExpanded();
      });
      content.addEventListener("click", () => {
        if (content.classList.contains("long") && !content.classList.contains("expanded") && !window.getSelection()?.toString()) toggleExpanded();
      });
      toggle.setAttribute("aria-expanded", String(this.expanded.has(expandedKey)));
      content.append(text, toggle);
      bubble.append(content);
      if (item.card) bubble.prepend(el("div", "ag-from-page", item.card.reply ? `Reply on card #${item.card.num}` : item.card.resume ? `Continue card #${item.card.num}` : `Comment on card #${item.card.num}`));
      else if (item.from === "page") bubble.prepend(el("div", "ag-from-page", "Sent by the page"));
      else if (item.from === "component") bubble.prepend(el("div", "ag-from-page", "Sent by a component"));
      else if (item.from === "scribe") bubble.prepend(el("div", "ag-from-page", "Sent by Scribe"));
      else if (item.from === "hook") bubble.prepend(el("div", "ag-from-page", "Sent by a hook"));
      const flags = hookFlags(item);
      if (flags) bubble.prepend(flags);
      else if (item.from === "agent") bubble.prepend(el("div", "ag-from-page", "Brief from the agent that started this helper"));
      // Your turn is marked with an arrow instead of a bubble.
      row.append(icon("you", "ag-ico ag-you"));
      row.append(bubble);
      const actions = el("div", "ag-user-actions");
      if (item.text) {
        const copy = button(icon("copy"), "ag-icon-btn ag-user-copy", () => {
          navigator.clipboard?.writeText(item.text)?.then(() => {
            copy.classList.add("done");
            setTimeout(() => copy.classList.remove("done"), 1200);
          });
        }, "Copy message");
        actions.append(copy);
      }
      if (item.turnId && !queued && !item.dropped && !item.steer) {
        actions.append(
          button(icon("revert"), "ag-icon-btn", () => this.rewindTo(item, true), "Retry message"),
          button(icon("edit"), "ag-icon-btn", () => this.rewindTo(item, false), "Change sent message")
        );
      }
      if (!item.dropped && !item.turnId && item.steer !== "folded" && !item.editing) {
        actions.append(
          button(icon("close"), "ag-icon-btn", () => this.queueAction("withdraw", item.id), "Cancel message"),
          button(icon("edit"), "ag-icon-btn", () => this.editQueued(item), "Edit message", false)
        );
      }
      if (item.editing) actions.append(button(icon("edit"), "ag-icon-btn", () => this.editQueued(item), "Resume editing message"));
      if (actions.childElementCount) row.append(actions);
      if (item.editing) {
        row.append(el("div", "ag-queued", "Editing — delivery paused"));
      } else if (item.steer === "waiting") {
        row.classList.add("steering");
        const target = emptyEnterTarget(this.threadId);
        const text = target?.id === item.id ? "Steering — waiting for a safe stop · Enter again to send it now" : "Steering — waiting for a safe stop";
        row.append(this.queuedHint(item, text, queuedItemAction(this.threadId, item)));
      } else if (item.steer === "folded") {
        row.classList.add("steered");
        row.append(el("div", "ag-queued", "Steered in"));
      } else if (queued) {
        const target = emptyEnterTarget(this.threadId);
        const send = emptyEnter() === "send";
        const text = target?.id === item.id ? `Queued · Enter again ${send ? "sends it now" : "steers it in"}` : "Queued";
        row.append(this.queuedHint(item, text, queuedItemAction(this.threadId, item)));
      }
      if (item.dropped) {
        row.classList.add("dropped");
        const again = el("div", "ag-queued");
        again.append(el("span", null, "Not sent — stopped before it ran · "), button("Send again", "ag-btn tiny", () => {
          this.input.value = item.text;
          this.autosize();
          this.send();
        }));
        row.append(again);
      }
      return row;
    }

    queuedHint(item, text, action) {
      const hint = el("div", "ag-queued");
      hint.append(el("span", null, text));
      if (action) {
        const send = action === "send-now";
        const btn = button(
          "",
          "ag-queued-act",
          () => this.queueAction(action, item.id),
          send ? "Stop the turn and send this message now" : "Hand this message to the running turn"
        );
        btn.append(icon(send ? "send" : "steer"), el("span", null, send ? "Send now" : "Steer"));
        hint.append(btn);
      }
      return hint;
    }

    renderItem(it, byParent, turn) {
      switch (it.kind) {
        case "user":
          return this.renderUser(it, false);
        case "images": {
          const node = el("div", "ag-output-images");
          const previews = it.images.map((file) => ({ ...file, url: sentFileUrl(it.threadId, file.id) }));
          previews.forEach((file, at) => {
            const open = () => window.scribePreview?.open(previews, at);
            const preview = button("", "ag-output-image", open);
            preview.setAttribute("aria-label", `Open ${file.name}`);
            const image = el("img");
            image.src = file.url;
            image.alt = file.name;
            image.loading = "lazy";
            preview.append(image);
            node.append(preview);
          });
          return node;
        }
        case "text": {
          const node = el("div", "ag-md");
          node.dataset.itemId = it.id;
          // The text is re-rendered as it streams, so its flags sit on the node (CSS shows them above it).
          if (it.flags?.length) node.dataset.flags = it.flags.map((flag) => flag.label).join(" · ");
          R.renderMarkdown(node, it.text, mdCtx);
          return node;
        }
        case "reasoning":
          return this.renderReasoning(it);
        case "tool":
          return this.renderTool(it, byParent);
        case "approval":
          return this.renderApproval(it);
        case "question":
          return this.renderQuestion(it);
        case "browser_handoff":
          return this.renderBrowserHandoff(it);
        case "plan":
          return this.renderPlan(it);
        case "usage_limit":
          return this.renderUsageLimit(it);
        case "settings":
          return this.renderSettings(it);
        case "secret":
          return this.renderSecret(it);
        case "component":
          return window.ScribeComponents.render(it, R, mdCtx);
        case "todos":
          return this.renderTodos(it);
        case "notice": {
          const n = el("div", `ag-notice ${it.level}`);
          n.append(el("span", null, it.text));
          if (it.level === "error" && /^(Folder not found|Not a folder|Cannot access folder): /.test(it.text)) {
            const recovery = button("Choose folder", "ag-btn small", async () => {
              try {
                if (openWorktree(this.thread())) {
                  await this.finishWorktree("leave");
                  if (openWorktree(this.thread())) return;
                }
                await this.pickOtherWorkspace();
              } catch (err) {
                notice(err.message);
              }
            });
            n.append(document.createTextNode(" "), recovery);
            const gone = /^Folder not found: (.+)$/.exec(it.text)?.[1];
            if (gone) {
              n.append(document.createTextNode(" "), button("Locate moved folder…", "ag-btn small", () => locateWorkspace(gone), "If the folder was renamed or moved: pick where it is now, and every thread and setting that used it follows"));
              if (Date.now() - missingAt > 2000) loadMissing();
            }
          }
          return n;
        }
        default:
          return null;
      }
    }

    toggle(key, node, cls = "open") {
      if (this.expanded.has(key)) this.expanded.delete(key);
      else this.expanded.add(key);
      node.classList.toggle(cls, this.expanded.has(key));
    }

    /* ----- find in thread (#1097): Ctrl+F searches the user's messages and the agent's answers ----- */

    openFind() {
      if (this.floating) return false;
      if (!this.find) {
        const bar = el("div", "ag-find");
        const box = el("div", "ag-find-box");
        const input = el("input", "ag-find-input");
        input.type = "text";
        input.placeholder = "Find in thread";
        input.spellcheck = false;
        input.setAttribute("aria-label", "Find in thread");
        const count = el("span", "ag-find-count");
        const regex = button(el("span", "ag-find-re", ".*"), "ag-icon-btn ag-find-regex", () => this.toggleFindRegex(), "Regular expression (Alt+X)");
        regex.setAttribute("aria-pressed", "false");
        const prev = button(icon("chevron", "ag-ico ag-find-up"), "ag-icon-btn", () => this.findStep(-1), "Previous match (Shift+F3)");
        const next = button(icon("chevron", "ag-ico ag-find-down"), "ag-icon-btn", () => this.findStep(1), "Next match (F3)");
        const close = button(icon("close"), "ag-icon-btn", () => this.closeFind(), "Close (Esc)");
        // Clicking the toggle or the arrows keeps typing in the field.
        for (const b of [regex, prev, next]) b.addEventListener("mousedown", (event) => event.preventDefault());
        box.append(input, regex);
        bar.append(box, count, prev, next, close);
        input.addEventListener("input", () => this.runFind(true));
        input.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            this.closeFind();
          } else if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            this.findStep(event.shiftKey ? -1 : 1);
          } else if (event.altKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyX" || event.key.toLowerCase() === "x")) {
            event.preventDefault();
            this.toggleFindRegex();
          }
        });
        this.find = { bar, input, count, regex, matches: [], at: -1, regex: false, timer: 0, observer: null };
      }
      const f = this.find;
      if (!f.bar.isConnected) {
        // A row the header grows below the title and scope.
        this.header.append(f.bar);
        f.observer = new MutationObserver(() => {
          clearTimeout(f.timer);
          f.timer = setTimeout(() => this.runFind(false), 150);
        });
        f.observer.observe(this.transcript, { childList: true, subtree: true, characterData: true });
        this.runFind(false);
      }
      f.input.focus();
      f.input.select();
      return true;
    }

    closeFind() {
      const f = this.find;
      if (!f?.bar.isConnected) return;
      f.observer?.disconnect();
      clearTimeout(f.timer);
      f.bar.remove();
      f.matches = [];
      f.at = -1;
      paintFind();
      this.focus();
    }

    findOpen() {
      return Boolean(this.find?.bar.isConnected);
    }

    toggleFindRegex() {
      const f = this.find;
      f.regex = !f.regex;
      f.bar.querySelector(".ag-find-regex").setAttribute("aria-pressed", String(f.regex));
      f.input.focus();
      this.runFind(true);
    }

    /** Matches the query in the transcript's user messages and answers (not tools or reasoning). */
    runFind(jump) {
      const f = this.find;
      const query = f.input.value;
      let pattern = null;
      f.input.classList.remove("bad");
      if (query) {
        try {
          pattern = new RegExp(f.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        } catch {
          f.input.classList.add("bad");
        }
      }
      const old = f.matches[f.at];
      const matches = [];
      if (pattern) {
        for (const node of this.transcript.querySelectorAll(".ag-user-text, .ag-turn-body > .ag-md")) {
          const texts = [];
          let full = "";
          const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          for (let t = walk.nextNode(); t; t = walk.nextNode()) {
            texts.push({ node: t, start: full.length });
            full += t.data;
          }
          const at = (offset, end) => {
            let i = texts.length - 1;
            // An end offset belongs to the text node it closes, a start offset to the one it opens.
            while (i > 0 && (end ? texts[i].start >= offset : texts[i].start > offset)) i -= 1;
            return [texts[i].node, offset - texts[i].start];
          };
          pattern.lastIndex = 0;
          for (let m = pattern.exec(full); m; m = pattern.exec(full)) {
            if (!m[0].length) {
              pattern.lastIndex += 1;
              continue;
            }
            const range = document.createRange();
            range.setStart(...at(m.index, false));
            range.setEnd(...at(m.index + m[0].length, true));
            matches.push({ range, node });
            if (matches.length >= 5000) break;
          }
        }
      }
      f.matches = matches;
      if (jump) {
        // A new query starts from the first match at or below the top of the view.
        const top = this.scroll.getBoundingClientRect().top;
        const below = matches.findIndex((m) => m.range.getBoundingClientRect().bottom >= top && m.range.getClientRects().length);
        f.at = matches.length ? Math.max(0, below) : -1;
      } else {
        // The transcript changed: stay on the same match where it still exists.
        const same = old ? matches.findIndex((m) => m.node === old.node && m.range.startOffset === old.range.startOffset) : -1;
        f.at = same >= 0 ? same : matches.length ? Math.min(Math.max(f.at, 0), matches.length - 1) : -1;
      }
      this.paintFindCount();
      paintFind();
      if (jump && f.at >= 0) this.revealFind();
    }

    findStep(dir) {
      const f = this.find;
      if (!f?.matches.length) return;
      f.at = (f.at + dir + f.matches.length) % f.matches.length;
      this.paintFindCount();
      paintFind();
      this.revealFind();
    }

    paintFindCount() {
      const f = this.find;
      f.count.textContent = !f.input.value ? "" : f.input.classList.contains("bad") ? "Bad pattern" : f.matches.length ? `${f.at + 1} of ${f.matches.length}` : "No results";
    }

    /** Scroll the current match into the middle of the view, opening a folded turn or long message first. */
    revealFind() {
      const match = this.find.matches[this.find.at];
      if (!match) return;
      const turn = match.node.closest(".ag-turn");
      if (turn && !turn.classList.contains("latest") && !turn.classList.contains("open") && match.node.closest(".ag-answer-earlier")) {
        turn.querySelector(":scope > .ag-turn-body > .ag-sum")?.click();
      }
      const content = match.node.closest(".ag-user-content");
      if (content?.classList.contains("long") && !content.classList.contains("expanded")) content.querySelector(".ag-user-expand")?.click();
      this.stopStickAnim();
      this.stick = false;
      const rect = match.range.getBoundingClientRect();
      const view = this.scroll.getBoundingClientRect();
      if (!rect.height) return;
      if (rect.top < view.top + 40 || rect.bottom > view.bottom - 20) {
        this.scroll.scrollTop += rect.top - view.top - (view.height - rect.height) / 2;
      }
    }

    /**
     * Back to just before a message: later turns leave the chat and their changes are undone. Then
     * the message is sent again (retry) or put back in the composer (edit).
     */
    async rewindTo(item, resend) {
      const t = this.thread();
      if (!t) return;
      if (t.status !== "idle" || t.queued) return notice("Stop the running turn first");
      const detail = S.details.get(t.id);
      const from = detail?.turns.get(item.turnId);
      if (!from) return;
      const later = [...detail.turns.values()].filter((x) => x.seq >= from.seq);
      const files = new Set(later.filter((x) => !x.reverted).flatMap((x) => (x.files || []).map((f) => f.path)));
      const page = later.some((x) => x.page?.after && !x.page.reverted);
      let keepChanges = false;
      if (later.length > 1 || files.size || page) {
        const choice = await confirmRewind({ turns: later.length, files: files.size, page, resend });
        if (!choice) return;
        keepChanges = choice.keepChanges;
      }
      let msg;
      try {
        msg = await api("POST", `/threads/${encodeURIComponent(t.id)}/rewind`, { itemId: item.id, keepChanges });
      } catch (err) {
        notice(err.message);
        return;
      }
      if (resend) {
        this.stick = true;
        await api("POST", `/threads/${encodeURIComponent(t.id)}/messages`, { text: msg.text, images: msg.images, files: msg.files, context: msg.context }).catch((err) => notice(err.message));
        return;
      }
      this.input.value = msg.text || "";
      this.clearAttachments();
      this.attachments = [...(msg.images || []), ...(msg.files || [])].map((f) => ({ ...f, size: Math.floor((f.data.length * 3) / 4), url: base64Url(f.data, f.mimeType) }));
      this.restoreContextChips(msg.context);
      this.renderContext();
      this.autosize();
      this.focus();
      this.input.setSelectionRange(this.input.value.length, this.input.value.length);
    }

    renderReasoning(it) {
      const running = !it.endedAt;
      const openDefault = sharedPrefs().getItem(LS.reasoning) === "1";
      const key = `r:${it.id}`;
      const isOpen = this.expanded.has(key) !== openDefault;
      const node = el("div", `ag-reason${isOpen ? " open" : ""}${running ? " live" : ""}`);
      node.dataset.itemId = it.id;
      const head = button("", "ag-reason-head", () => {
        this.toggle(key, node);
        if (node.classList.contains("open")) fillLazy(node);
      });
      const secs = it.endedAt && it.endedAt - it.startedAt >= 1000 ? R.duration(it.endedAt - it.startedAt) : "";
      head.append(icon("think"), el("span", "ag-reason-label", running ? "Thinking" : `Thought${secs ? ` for ${secs}` : ""}`), el("span", "ag-reason-preview", lastLine(it.text)), ...[hookFlags(it)].filter(Boolean), icon("chevron", "ag-ico ag-chev"));
      const body = el("div", "ag-reason-body ag-md");
      const fill = () => R.renderMarkdown(body, it.text, mdCtx);
      if (isOpen) fill();
      else lazyBodies.set(node, fill);
      node.append(head, body);
      return node;
    }

    renderExplore(items, byParent, groupKey) {
      const key = `g:${items[0].id}`;
      const running = items.some((it) => it.status === "running" || it.status === "pending");
      const node = el("div", `ag-group${this.expanded.has(key) ? " open" : ""}${running ? " live" : ""}`);
      const reads = items.filter((it) => it.tool === "read").length;
      const searches = items.filter((it) => it.tool === "search").length;
      const other = items.length - reads - searches;
      const parts = [];
      if (reads) parts.push(`${reads} file${reads === 1 ? "" : "s"}`);
      if (searches) parts.push(`${searches} search${searches === 1 ? "" : "es"}`);
      if (other) parts.push(`${other} step${other === 1 ? "" : "s"}`);
      node.dataset.key = key;
      // dom-sync patches the group in the page from each new copy, so the handler finds the live node and
      // the latest fill by key rather than closing over this copy.
      const head = button("", "ag-group-head", (event) => {
        const live = event.currentTarget.closest(".ag-group");
        this.toggle(key, live);
        const fill = this.groupFills.get(key);
        if (fill && live.classList.contains("open")) {
          this.groupFills.delete(key);
          fill(live.querySelector(".ag-group-body"));
        }
      });
      head.dataset.key = key;
      head.append(
        running ? el("span", "ag-spin") : icon("search"),
        el("span", "ag-group-label", `${running ? "Exploring" : "Explored"} ${parts.join(", ")}`),
        el("span", "ag-group-preview", items[items.length - 1].title),
        icon("chevron", "ag-ico ag-chev")
      );
      const body = el("div", "ag-group-body");
      // A closed group's steps are drawn the first time it opens.
      const fill = (target) => {
        for (const it of items) target.append(this.itemNode(it, byParent, groupKey, () => this.renderTool(it, byParent)));
      };
      if (node.classList.contains("open")) {
        this.groupFills.delete(key);
        fill(body);
      } else this.groupFills.set(key, fill);
      node.append(head, body);
      return node;
    }

    renderTool(it, byParent) {
      const helper = helperCall(it);
      if (helper && !helper.existing) return this.renderHelperCall(it, helper);
      const renamed = threadRenameTitle(it);
      if (renamed) {
        // A finished rename reads as an event in the timeline rather than a tool step.
        const node = el("div", "ag-rename");
        node.dataset.itemId = it.id;
        node.append(icon("pen"), el("span", null, "Renamed chat to"), el("span", "ag-rename-title", renamed));
        return node;
      }
      const key = `t:${it.id}`;
      const task = it.task;
      const open = this.expanded.has(key);
      const node = el("div", `ag-tool k-${it.tool} s-${it.status}${task ? ` has-task ts-${task.status}` : ""}${open ? " open" : ""}`);
      node.dataset.itemId = it.id;
      if (helper) {
        node.classList.add("ag-helper-action");
        if (helper.id) node.dataset.helper = helper.id;
      }
      const head = button("", "ag-tool-head", () => {
        this.toggle(key, node);
        if (node.classList.contains("open")) fillLazy(node);
      });
      // A task outlives its tool call: a background agent is still working after the call returned.
      const busy = task ? task.status === "running" : it.status === "running" || it.status === "pending";
      const failed = task ? task.status === "error" : it.status === "error";
      const status = busy ? el("span", "ag-spin") : failed ? icon("cross", "ag-ico ag-st-err") : icon(helper ? "task" : it.tool, "ag-ico");
      head.append(status);
      const label = el("span", "ag-tool-label");
      const page = pageTool(it);
      const browser = browserOpenInfo(it);
      const fileSummary = fileToolSummary(it);
      const scribe = !page && !browser && !fileSummary ? scribeToolLabel(it) : null;
      if (helper) {
        const action = helper.input.stop === true ? "Stop helper" : typeof helper.input.task === "string" && helper.input.task.trim() ? "Follow up helper" : "Wait for helper";
        label.append(el("span", "ag-tool-verb", action), el("span", "ag-tool-title", helper.thread ? helperName(helper.thread) : helper.id));
      } else if (page) {
        label.append(...this.pageToolLabel(page));
      } else if (browser) {
        const verb = it.status === "error" ? "Open" : it.status === "done" ? "Opened" : "Opening";
        const title = el("span", "ag-tool-title", browser.title);
        const tip = browser.url || browser.key || browser.title;
        title.dataset.tooltip = tip;
        title.setAttribute("aria-description", tip);
        label.append(el("span", "ag-tool-verb", verb), title);
      } else if (fileSummary) {
        const title = el("span", "ag-tool-title", fileSummary);
        title.dataset.tooltip = fileSummary;
        title.setAttribute("aria-description", fileSummary);
        label.append(title);
      } else if ((it.tool === "edit" || it.tool === "delete") && (it.files?.length || it.paths?.length)) {
        const files = it.files?.length ? it.files : it.paths.map((p) => ({ path: p }));
        label.append(el("span", "ag-tool-verb", it.tool === "delete" ? "Delete" : files.some((f) => f.status === "A") ? "Create" : "Edit"));
        for (const f of files.slice(0, 3)) {
          const chip = el("span", "ag-file");
          chip.append(el("span", "ag-fname", R.basename(f.path)));
          if (f.added !== undefined) chip.append(R.counts(f.added, f.removed));
          chip.dataset.tooltip = f.path;
          label.append(chip);
        }
        if (files.length > 3) label.append(el("span", "ag-muted", `+${files.length - 3} more`));
      } else if (it.tool === "execute") {
        label.append(el("code", "ag-cmd", shellCommandText(it.detail || it.title)));
        if (it.detail && it.title && it.title !== it.detail && !it.title.startsWith("`")) label.dataset.tooltip = it.title;
      } else if (scribe) {
        label.append(el("span", "ag-tool-verb", scribe.verb));
        if (scribe.target) {
          const title = el("span", "ag-tool-title", scribe.target);
          title.dataset.tooltip = scribe.target;
          label.append(title);
        }
      } else {
        label.append(el("span", "ag-tool-title", it.title));
      }
      head.append(label);
      const flags = hookFlags(it);
      if (flags) head.append(flags);
      if (task) head.append(el("span", `ag-task-badge ts-${task.status}`, taskStatusLabel(task)));
      if (it.exitCode !== undefined && it.tool === "execute") head.append(el("span", `ag-exit${it.exitCode === 0 ? " ok" : " bad"}`, it.exitCode === 0 ? "exit 0" : `exit ${it.exitCode}`));
      if (it.endedAt && it.startedAt && it.endedAt - it.startedAt > 1500) head.append(el("span", "ag-muted ag-dur", R.duration(it.endedAt - it.startedAt)));
      else if (busy && !task && it.startedAt && !it.endedAt) head.append(toolTimer(it.startedAt));
      head.append(icon("chevron", "ag-ico ag-chev"));
      node.append(head);
      if (task) node.append(this.renderTaskLine(it));
      if (browser) node.append(this.browserToolWidget(it, browser, latestBrowserOpenId(it.threadId) === it.id));
      const children = byParent.get(it.toolId);
      const steps = children ? children.filter((c) => c.kind === "tool").length : 0;
      if (steps) label.append(el("span", "ag-muted", ` · ${steps} ${steps === 1 ? "step" : "steps"}`));
      const body = el("div", "ag-tool-body");
      const fill = () => {
        if (page) {
          this.pageToolBody(body, it, page);
        } else if (it.tool === "execute") {
          if (it.detail && it.title && !it.title.startsWith("`") && it.title !== it.detail) body.append(el("div", "ag-tool-desc", it.title));
          // The head cuts the command to one line; the body has all of it.
          if (it.detail) body.append(el("pre", "ag-pre small ag-cmd-full", shellCommandText(it.detail)));
        } else if (it.detail && it.tool !== "execute" && !(it.tool === "task" && typeof it.input?.prompt === "string")) body.append(el("pre", "ag-pre small", it.detail));
        if (it.diff) {
          const files = R.parsePatch(it.diff);
          for (const f of files) {
            const fh = el("div", "ag-inline-diff-head");
            fh.append(el("span", "ag-fpath", f.path), R.counts(f.added, f.removed), button("View changes", "ag-btn tiny", () => openDiff({ kind: "turn", threadId: it.threadId, turnId: it.turnId, path: f.path })));
            const diff = R.renderDiffFile(f, { collapsedAfter: 160 });
            window.scribeIntegrations?.decorateDiff(fh, diff, { threadId: it.threadId, turnId: it.turnId }, f, notice);
            body.append(fh, diff);
          }
        } else if (it.tool === "task" && typeof it.input?.prompt === "string") {
          // The brief the agent gave its subagent, readable rather than as JSON.
          const brief = el("div", "ag-task-brief");
          brief.append(el("div", "ag-task-brief-label", it.input.subagent_type ? `Brief for ${it.input.subagent_type}` : "Brief"));
          const md = el("div", "ag-md small");
          R.renderMarkdown(md, it.input.prompt, mdCtx);
          brief.append(md);
          body.append(brief);
        } else if (it.input && (it.tool === "mcp" || it.tool === "other" || it.tool === "fetch" || it.tool === "task") && !browser) {
          body.append(fieldsView(it.input) || el("pre", "ag-pre small", jsonText(it.input)));
        }
        // A background task's tool result is only the launch receipt; its outcome is on the task line.
        if (it.output && it.tool !== "read" && !task?.background && !page && !browser) {
          const result = it.tool === "mcp" ? parseToolJson(it.output) : null;
          const text = (result && resultText(result)) || it.output;
          const out = el("pre", "ag-pre ag-out", text.length > 6000 ? `${text.slice(0, 6000)}\n…` : text);
          body.append(out);
        }
        if (children?.length) {
          const sub = el("div", "ag-subtools");
          for (const child of children) {
            const n = child.kind === "tool" ? this.renderTool(child, byParent) : this.renderItem(child, byParent);
            if (n) sub.append(n);
          }
          body.append(sub);
        }
      };
      // A collapsed step builds its body (diffs, briefs, output) the first time it is opened.
      if (open || page) fill();
      else if (toolHasBody(it, children)) lazyBodies.set(node, fill);
      if (body.childElementCount || lazyBodies.has(node)) node.append(body);
      else node.classList.add("bare");
      return node;
    }

    /**
     * A helper launch as a task row: the helper and its model in the head, under it what the helper
     * is doing now (or how it ended) with a way into its thread, and the brief and report in the body.
     */
    renderHelperCall(it, call) {
      const key = `t:${it.id}`;
      const h = call.thread;
      const state = call.state;
      const node = el("div", `ag-tool ag-helper-call has-task ts-${state === "waiting" ? "running" : state} s-${it.status}${this.expanded.has(key) ? " open" : ""}`);
      node.dataset.itemId = it.id;
      if (call.id) node.dataset.helper = call.id;
      if (call.live) node.dataset.live = "1";
      const head = button("", "ag-tool-head", () => h ? this.openHelper(h.id) : this.toggle(key, node));
      head.append(call.live ? el("span", "ag-spin") : state === "error" ? icon("cross", "ag-ico ag-st-err") : icon("task", "ag-ico"));
      const label = el("span", "ag-tool-label");
      const task = typeof call.input.task === "string" ? call.input.task.trim() : "";
      const name = h ? helperName(h) : task.split("\n")[0] || "Helper agent";
      const title = el("span", "ag-tool-title", name);
      title.dataset.tooltip = name;
      label.append(el("span", "ag-tool-verb", "Helper"), title);
      const model = h ? modelLabel(h.provider, h.model) : [call.input.provider, call.input.model].filter((v) => typeof v === "string" && v).join(" · ");
      head.append(label);
      if (model) {
        const chip = el("span", "ag-muted ag-helper-model");
        if (h) chip.append(providerIcon(h.provider));
        chip.append(el("span", null, model));
        head.append(chip);
      }
      head.append(el("span", `ag-task-badge ts-${state}`, { running: "working", waiting: "needs you", done: "done", error: "failed", stopped: "stopped" }[state]));
      if (it.endedAt && it.startedAt && it.endedAt - it.startedAt > 1500) head.append(el("span", "ag-muted ag-dur", R.duration(it.endedAt - it.startedAt)));
      if (h) head.setAttribute("aria-label", `Open helper: ${name}`);
      node.append(head);

      const line = el("div", "ag-task-line");
      const files = Array.isArray(call.result?.files) ? call.result.files : [];
      const what = call.live
        ? h
          ? helperStep(h)
          : "Waiting to start…"
        : state === "error"
          ? String(call.result?.error || it.output || "").trim().split("\n")[0]
          : files.length
            ? `Changed ${files.length} ${files.length === 1 ? "file" : "files"}`
            : "";
      if (what) {
        const text = el("span", "ag-task-summary", what);
        text.dataset.tooltip = what;
        line.append(text);
      }
      const tokens = (call.result?.tokens?.input || 0) + (call.result?.tokens?.output || 0);
      if (tokens) line.append(el("span", "ag-task-usage", `${tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : tokens} tokens`));
      if (h) {
        const actions = el("span", "ag-task-actions");
        const summaryLabel = el("span", null, this.expanded.has(key) ? "Hide summary" : "Show summary");
        const summary = button("", "ag-btn small ghost ag-helper-summary", (event) => {
          event.stopPropagation();
          this.toggle(key, node);
          summaryLabel.textContent = this.expanded.has(key) ? "Hide summary" : "Show summary";
          summary.setAttribute("aria-expanded", String(this.expanded.has(key)));
        });
        summary.append(icon("chevron", "ag-ico ag-chev"), summaryLabel);
        summary.setAttribute("aria-expanded", String(this.expanded.has(key)));
        actions.append(summary);
        if (call.live && h.status !== "idle") {
          actions.append(
            button(icon("stop"), "ag-send stop ag-helper-stop", (event) => {
              event.stopPropagation();
              event.currentTarget.disabled = true;
              api("POST", `/threads/${encodeURIComponent(h.id)}/cancel`).catch((err) => notice(err.message));
            }, "Stop this helper")
          );
          actions.lastChild.setAttribute("aria-label", "Stop this helper");
        }
        line.append(actions);
      }
      if (line.childElementCount) node.append(line);
      if (h) node.addEventListener("click", (event) => {
        if (!event.target.closest("button, a, input, .ag-tool-body")) this.openHelper(h.id);
      });

      const body = el("div", "ag-tool-body");
      const part = (heading, text) => {
        const wrap = el("div", "ag-task-brief");
        wrap.append(el("div", "ag-task-brief-label", heading));
        const md = el("div", "ag-md small");
        R.renderMarkdown(md, text, mdCtx);
        wrap.append(md);
        body.append(wrap);
      };
      if (task) part(typeof call.input.thread === "string" && call.input.thread ? "Follow-up" : "Brief", task);
      if (typeof call.result?.reply === "string" && call.result.reply) part("Report", call.result.reply);
      if (files.length) body.append(el("pre", "ag-pre small", files.join("\n")));
      if (!call.result && it.output) body.append(el("pre", "ag-pre ag-out", it.output.length > 6000 ? `${it.output.slice(0, 6000)}\n…` : it.output));
      if (body.childElementCount) node.append(body);
      else node.classList.add("bare");
      return node;
    }

    /** A helper of this thread changed: bring its rows in the transcript and the strip above the input up to date. */
    onHelper(helper) {
      if (helper.status === "idle" && !S.details.has(helper.id) && !S.loading.has(helper.id)) {
        ensureDetail(helper.id).then((detail) => { if (detail) this.onHelper(S.threads.get(helper.id) || helper); });
      }
      const detail = S.details.get(this.threadId);
      for (const node of this.transcript.querySelectorAll(".ag-helper-call, .ag-helper-action")) {
        if (node.dataset.helper && node.dataset.helper !== helper.id) continue;
        const it = detail?.byId.get(node.dataset.itemId);
        const call = it && helperCall(it);
        if (call && call.id === helper.id) node.replaceWith(this.renderTool(it, new Map()));
      }
      this.renderHelperDock();
    }

    /** True while a working helper's row in the transcript is in view: the strip above the input then leaves it out. */
    helperRowInView(id) {
      const view = this.scroll.getBoundingClientRect();
      if (!view.height) return false;
      for (const node of this.transcript.querySelectorAll(".ag-helper-call[data-live]")) {
        if (node.dataset.helper !== id) continue;
        const rect = node.getBoundingClientRect();
        if (rect.height && rect.bottom > view.top + 8 && rect.top < view.bottom - 8) return true;
      }
      return false;
    }

    /**
     * Above the input: this thread's helpers that are working, each with its live step, a click into
     * its thread and a stop button. Ones whose row in the transcript is in view are left out, and
     * more than fit fold into one line.
     */
    renderHelperDock() {
      const box = this.helperDock;
      const busy = this.threadId ? helpersOf(this.threadId).filter((t) => t.status !== "idle" && !t.archived) : [];
      const approvals = busy.filter((t) => t.asking?.kind === "approval");
      const approvalKey = JSON.stringify(approvals.map((t) => [t.id, t.title, t.model, t.asking]));
      if (approvalKey !== this.helperApprovalKey) {
        this.helperApprovalKey = approvalKey;
        this.helperApprovals.replaceChildren();
        this.helperApprovals.hidden = !approvals.length;
        for (const t of approvals) {
          const wrap = el("div", "ag-helper-approval");
          wrap.append(button(`Helper · ${helperName(t)} · ${modelLabel(t.provider, t.model)}`, "ag-helper-approval-name", () => this.openHelper(t.id)));
          wrap.append(this.renderApproval({ ...t.asking, id: t.asking.itemId, requestId: t.asking.itemId, options: t.asking.options || [], status: "pending" }));
          this.helperApprovals.append(wrap);
        }
      }
      this.helpersBusy = busy.length;
      const shown = busy.filter((t) => !this.helperRowInView(t.id));
      const limit = this.variant === "dock" ? 1 : 3;
      const fold = shown.length > limit;
      const open = fold && this.helpersOpen;
      const key = JSON.stringify([open, shown.map((t) => [t.id, t.status, helperStep(t), t.title])]);
      if (key === this.helperDockKey) return;
      this.helperDockKey = key;
      box.replaceChildren();
      box.hidden = !shown.length;
      if (!shown.length) return;
      if (fold) {
        const waiting = shown.filter((t) => t.status === "waiting").length;
        const sum = button("", `ag-helper-row ag-helper-sum${open ? " open" : ""}`, () => {
          this.helpersOpen = !this.helpersOpen;
          this.renderHelperDock();
        }, open ? "Show one line" : "Show each helper");
        sum.append(
          waiting ? el("span", "ag-dot s-waiting") : el("span", "ag-spin"),
          el("span", "ag-helper-name", `${shown.length} helpers working`),
          el("span", "ag-helper-step", waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} your answer` : helperStep(shown[shown.length - 1])),
          icon("chevron", "ag-ico ag-chev")
        );
        box.append(sum);
        if (!open) return;
      }
      for (const t of shown) {
        const item = el("div", "ag-helper-item");
        const row = button("", "ag-helper-row", () => this.openHelper(t.id), "Open the helper's thread");
        row.append(
          t.status === "waiting" ? el("span", "ag-dot s-waiting") : el("span", "ag-spin"),
          providerIcon(t.provider),
          el("span", "ag-helper-name", helperName(t)),
          el("span", "ag-helper-step", helperStep(t))
        );
        item.append(
          row,
          button(icon("stop"), "ag-icon-btn small ag-helper-stop", (event) => {
            event.stopPropagation();
            api("POST", `/threads/${encodeURIComponent(t.id)}/cancel`).catch((err) => notice(err.message));
          }, "Stop this helper")
        );
        item.lastChild.setAttribute("aria-label", "Stop this helper");
        box.append(item);
      }
    }

    /** Above the input: plugin tasks this thread started that are still running, with progress and Stop. */
    renderTaskDock() {
      const box = this.taskDock;
      if (!box) return;
      if (this.threadId) loadPluginTasks(this.threadId);
      const running = [...(this.threadId && S.pluginTasks.get(this.threadId)?.values() || [])].filter((t) => t.status === "running").sort((a, b) => a.startedAt - b.startedAt);
      const stale = (t) => Date.now() - t.updatedAt > TASK_STALE_MS;
      const key = running.length ? JSON.stringify(running.map((t) => [t.id, t.title, t.progress, t.stopRequested, stale(t)])) : "";
      if (key === this.taskDockKey) return;
      this.taskDockKey = key;
      box.replaceChildren();
      box.hidden = !running.length;
      for (const t of running) {
        const item = el("div", "ag-helper-item ag-task-item");
        const pct = Number.isFinite(t.progress?.pct) ? t.progress.pct : null;
        const step = t.stopRequested ? "Stopping…" : stale(t) ? `No progress for ${Math.round((Date.now() - t.updatedAt) / 60_000)} min` : [pct !== null ? `${pct}%` : "", t.progress?.text || ""].filter(Boolean).join(" · ");
        const row = el("div", "ag-helper-row ag-task-row");
        row.append(stale(t) ? el("span", "ag-dot s-waiting") : el("span", "ag-spin"), el("span", "ag-helper-name", t.title), el("span", "ag-helper-step", step));
        if (pct !== null) row.style.setProperty("--task-pct", `${pct}%`);
        const stop = button(icon("stop"), "ag-icon-btn small ag-helper-stop", () => {
          stop.disabled = true;
          fetch(`/api/plugins/${encodeURIComponent(t.plugin)}/tasks/${encodeURIComponent(t.id)}/stop`, { method: "POST" })
            .then(async (res) => { const data = await res.json(); if (!res.ok) throw new Error(data.error || "Couldn't stop the task"); if (data.task) window.dispatchEvent(new CustomEvent("scribe:plugin-task", { detail: data.task })); })
            .catch((err) => { stop.disabled = false; notice(err.message); });
        }, "Stop this task");
        stop.setAttribute("aria-label", "Stop this task");
        stop.disabled = !!t.stopRequested;
        item.append(row, stop);
        box.append(item);
      }
    }

    /** The thread's scheduled continuation (#1064): when, its message, and Continue now / Cancel. */
    renderScheduleDock() {
      const box = this.scheduleDock;
      if (!box) return;
      const s = this.thread()?.scheduled;
      const key = s ? JSON.stringify([this.threadId, s.at, s.message || ""]) : "";
      if (key === this.scheduleDockKey) return;
      this.scheduleDockKey = key;
      box.replaceChildren();
      box.hidden = !s;
      if (!s) return;
      const threadId = this.threadId;
      const item = el("div", "ag-helper-item");
      const row = el("div", "ag-helper-row ag-schedule-row");
      const step = el("span", "ag-helper-step", s.message || "Goes on with the task");
      if (s.message) step.dataset.tooltip = s.message;
      row.append(icon("clock"), el("span", "ag-helper-name", `Continues ${scheduleTime(s.at)}`), step);
      const btns = el("span", "ag-act-btns");
      const answer = (go) => async () => {
        for (const b of btns.querySelectorAll("button")) b.disabled = true;
        try {
          await api("POST", `/threads/${encodeURIComponent(threadId)}/schedule`, { continue: go });
        } catch (err) {
          notice(err.message);
          for (const b of btns.querySelectorAll("button")) b.disabled = false;
        }
      };
      btns.append(button("Continue now", "ag-btn tiny primary", answer(true)), button("Cancel", "ag-btn tiny", answer(false)));
      item.append(row, btns);
      box.append(item);
    }

    /** A Scribe page write's head: what it did, and the page as a chip that opens it. */
    pageToolLabel(page) {
      const parts = [];
      const chip = page.ref ? this.pageChip(page) : null;
      if (page.name === "page_action") {
        if (chip) parts.push(chip);
        const text = el("span", "ag-tool-verb ag-tool-title", page.summary);
        text.dataset.tooltip = page.summary;
        parts.push(text);
        return parts;
      }
      parts.push(el("span", "ag-tool-verb", page.verb));
      if (chip) parts.push(chip);
      if (page.summary) parts.push(el("span", "ag-muted ag-tool-title", page.summary));
      return parts;
    }

    pageChip(page) {
      const chip = el("span", "ag-page-chip", page.title);
      chip.setAttribute("role", "link");
      const open = (event) => {
        if (event.type === "auxclick" && event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        app()?.openLink(page.ref, event, { mode: "peek" });
      };
      chip.addEventListener("click", open);
      chip.addEventListener("auxclick", open);
      chip.addEventListener("mousedown", (event) => { if (event.button === 1) event.preventDefault(); });
      return chip;
    }

    /** A Scribe page write's body: open the page, then what changed in a readable form, and the raw call one click away. */
    pageToolBody(body, it, page) {
      const input = isRecord(it.input) ? it.input : {};
      if (page.ref) {
        const actions = el("div", "ag-page-tool-actions");
        const open = (mode) => (event) => {
          event.stopPropagation();
          app()?.openLink(page.ref, mode ? null : event, { mode });
        };
        actions.append(button("Open", "ag-btn tiny", open(null)), button("Peek", "ag-btn tiny", open("peek")), button("Split", "ag-btn tiny", open("split")));
        body.append(actions);
      }
      if (it.status === "error" && it.output) body.append(el("pre", "ag-pre ag-out", it.output.slice(0, 2000)));
      if (page.name === "page_show") {
        if (typeof input.htmlPath === "string") body.append(el("div", "ag-tool-desc", `Loaded HTML from ${input.htmlPath}`));
      } else if (page.name === "page_patch") {
        const edits = Array.isArray(input.edits) ? input.edits.filter(isRecord) : [];
        edits.forEach((edit, i) => {
          const file = snippetDiff(String(edit.oldString ?? ""), String(edit.newString ?? ""));
          const head = el("div", "ag-inline-diff-head");
          const name = edits.length > 1 ? `Edit ${i + 1}${edit.replaceAll ? " (all matches)" : ""}` : edit.replaceAll ? "All matches" : "Edit";
          head.append(el("span", "ag-fpath", name), R.counts(file.added, file.removed));
          body.append(head, R.renderDiffFile(file, { collapsedAfter: 80 }));
        });
        if (typeof input.htmlPath === "string") body.append(el("div", "ag-tool-desc", `Replaced the HTML with ${input.htmlPath}`));
        if (typeof input.title === "string") body.append(el("div", "ag-tool-desc", `Renamed to “${input.title}”`));
      } else if (page.name === "page_update") {
        const ops = Array.isArray(input.ops) ? input.ops.filter(isRecord) : [];
        if (ops.length) {
          const list = el("div", "ag-page-ops");
          for (const op of ops.slice(0, 40)) list.append(el("div", "ag-page-op", opLine(op)));
          if (ops.length > 40) list.append(el("div", "ag-muted", `+${ops.length - 40} more`));
          body.append(list);
        }
      } else if (page.name === "page_action") {
        const args = isRecord(input.args) ? input.args : {};
        const text = [args.text, args.summary, args.note, args.description].find((v) => typeof v === "string" && v.trim());
        if (text) {
          const md = el("div", "ag-md small ag-page-tool-text");
          R.renderMarkdown(md, text, mdCtx);
          body.append(md);
        }
      }
      const rawKey = `raw:${it.id}`;
      const raw = el("div", `ag-page-raw${this.expanded.has(rawKey) ? " open" : ""}`);
      const toggle = button("Raw call", "ag-btn tiny ag-page-raw-toggle", (event) => {
        event.stopPropagation();
        this.toggle(rawKey, raw);
      });
      const shown = { ...input };
      if (typeof shown.html === "string" && shown.html.length > 600) shown.html = `${shown.html.slice(0, 600)}… (${shown.html.length} chars)`;
      const rawBody = el("div", "ag-page-raw-body");
      rawBody.append(el("pre", "ag-pre small", jsonText(shown)));
      if (it.output && it.status !== "error") rawBody.append(el("pre", "ag-pre ag-out", it.output.length > 6000 ? `${it.output.slice(0, 6000)}\n…` : it.output));
      raw.append(toggle, rawBody);
      body.append(raw);
    }

    /** Below a browser_open row: globe, title + URL, and a live thumb on the thread's latest call. */
    browserToolWidget(it, info, live) {
      const widget = el("div", `ag-browser-widget${live ? " live" : ""}`);
      const top = el("div", "ag-browser-widget-head");
      top.append(icon("globe"));
      const copy = el("div", "ag-browser-copy");
      copy.append(el("div", "ag-browser-name", info.title));
      const href = info.url || info.key;
      if (href && href !== info.title) copy.append(el("div", "ag-browser-href", href));
      top.append(copy, button("Open view", "ag-btn tiny", (event) => {
        event.stopPropagation();
        void openBrowserView(it.threadId);
      }));
      widget.append(top);
      if (live) {
        const stage = el("div", "ag-browser-thumb");
        const img = el("img");
        img.alt = "";
        img.draggable = false;
        stage.append(img);
        stage.addEventListener("click", (event) => {
          event.stopPropagation();
          void openBrowserView(it.threadId);
        });
        widget.append(stage);
        observeBrowserThumb(img, it.threadId);
      }
      if (it.status === "error" && it.output) widget.append(el("pre", "ag-pre ag-out", it.output.slice(0, 2000)));
      return widget;
    }

    /** Under a task's head, always visible: what it is doing now (or how it ended), its usage, and its controls. */
    renderTaskLine(it) {
      const task = it.task;
      const line = el("div", "ag-task-line");
      const running = task.status === "running";
      const what = task.summary || (running ? (task.lastTool ? `Using ${task.lastTool}` : "Starting…") : "");
      // A stopped task reports its own description as the summary; the head already says it.
      if (what && !(it.title || "").endsWith(what)) {
        const text = el("span", "ag-task-summary", what);
        text.dataset.tooltip = what;
        line.append(text);
      }
      const usage = [];
      if (task.toolUses) usage.push(`${task.toolUses} ${task.toolUses === 1 ? "tool use" : "tool uses"}`);
      if (task.tokens) usage.push(`${task.tokens >= 1000 ? `${Math.round(task.tokens / 1000)}k` : task.tokens} tokens`);
      if (task.durationMs) usage.push(R.duration(task.durationMs));
      if (usage.length) line.append(el("span", "ag-task-usage", usage.join(" · ")));
      if (running) {
        const actions = el("span", "ag-task-actions");
        const call = (action, label) =>
          button(label, "ag-btn tiny", async (event) => {
            event.stopPropagation();
            event.currentTarget.disabled = true;
            try {
              const result = await api("POST", `/threads/${encodeURIComponent(it.threadId)}/tasks/${encodeURIComponent(it.id)}/${action}`);
              if (action === "background" && result && result.moved === false) notice("It already finished or is not running in the foreground");
            } catch (err) {
              notice(err.message);
              event.currentTarget.disabled = false;
            }
          });
        // Only a call the turn is still waiting on can move to the background.
        if (!task.background && (it.status === "running" || it.status === "pending")) actions.append(call("background", "Run in background"));
        actions.append(call("stop", "Stop"));
        line.append(actions);
      }
      if (!line.childElementCount) line.hidden = true;
      return line;
    }

    renderApproval(it) {
      const node = el("div", `ag-card ag-approval${it.tone ? " ag-approval-internal" : ""} s-${it.status}`);
      node.dataset.itemId = it.id;
      if (it.status !== "pending") {
        cardNotes.delete(`approval:${it.id}`);
        const opt = it.options.find((o) => o.id === it.decision);
        const allowed = opt ? opt.kind.startsWith("allow") : false;
        node.classList.add("done");
        node.append(icon(it.status === "expired" ? "other" : allowed ? "check" : "cross", `ag-ico ${allowed ? "ag-st-ok" : "ag-st-err"}`), el("span", "ag-card-line", `${it.status === "expired" ? "Not answered" : opt?.label || it.decision}: ${it.title}`));
        if (it.note) node.append(el("span", "ag-muted", ` — ${it.note}`));
        return node;
      }
      const head = el("div", "ag-card-head");
      head.append(icon(it.tone === "harness" ? "gear" : "shield"), el("span", "ag-card-title", it.title));
      node.append(head);
      if (it.detail) node.append(el("pre", "ag-pre small", it.detail));
      if(/^\/api\/plugins\/reviews\/[0-9a-f-]+$/.test(it.sourceUrl||""))node.append(button("View source","ag-btn small",()=>window.scribePreview.open({url:it.sourceUrl,name:"plugin-source.txt",mimeType:"text/plain"})));
      const note = keepNote(el("input", "ag-input small"), `approval:${it.id}`);
      note.placeholder = "Note for the agent (optional, sent with Deny)";
      const actions = el("div", "ag-card-actions");
      for (const opt of it.options) {
        const primary = opt.kind === "allow_once";
        const b = button(opt.label, `ag-btn small${primary ? " primary" : ""}${opt.kind.startsWith("reject") ? " danger" : ""}`, async () => {
          for (const x of actions.querySelectorAll("button")) x.disabled = true;
          try {
            await api("POST", `/approvals/${encodeURIComponent(it.requestId)}`, { optionId: opt.id, note: opt.kind.startsWith("reject") ? note.value : undefined });
          } catch (err) {
            notice(err.message);
            for (const x of actions.querySelectorAll("button")) x.disabled = false;
          }
        });
        if (opt.description) b.setAttribute("aria-description", opt.description);
        // What a lasting grant covers is spelled out under the buttons; other options keep a tooltip.
        if (opt.description && opt.kind !== "allow_always") b.dataset.tooltip = opt.description;
        actions.append(b);
      }
      node.append(note, actions);
      const lasting = it.options.filter((o) => o.kind === "allow_always" && o.description);
      if (lasting.length) {
        const foot = el("div", "ag-approval-foot");
        for (const opt of lasting) {
          const line = el("div");
          line.append(el("b", "", `${opt.label}:`), document.createTextNode(` ${opt.description}`));
          foot.append(line);
        }
        node.append(foot);
      }
      return node;
    }

    renderQuestion(it) {
      if (it.page) return this.renderPageQuestion(it);
      const node = el("div", `ag-card ag-question s-${it.status}`);
      node.dataset.itemId = it.id;
      if (it.status !== "pending") {
        closeQuestionForm(it.id);
        node.classList.add("done");
        const parts = it.questions.map((q) => {
          const given = questionAnswerText(q, it.answers?.[q.id] || []);
          const note = it.notes?.[q.id];
          const answer = given.length ? given.join(", ") : it.status === "skipped" ? "Skipped" : "—";
          return `${q.prompt}: ${answer}${note ? ` (${note})` : ""}`;
        });
        const line = el("span", "ag-card-line", parts.join(" · ") || (it.status === "skipped" ? "Skipped" : "Not answered"));
        line.dataset.tooltip = line.textContent;
        node.append(
          icon(it.status === "answered" ? "check" : "cross", `ag-ico ${it.status === "answered" ? "ag-st-ok" : "ag-st-err"}`),
          line
        );
        return node;
      }
      const head = el("div", "ag-card-head");
      head.append(icon("question"), el("span", "ag-card-title", it.title || (it.questions.length > 1 ? "The agent has questions" : "The agent has a question")));
      node.append(head);
      const draft = questionDraft(it.id);
      const skip = button("Skip", "ag-btn small", async () => {
        await api("POST", `/questions/${encodeURIComponent(it.requestId)}`, { skip: true }).catch((err) => notice(err.message));
      });
      const actions = el("div", "ag-card-actions");
      if (it.display === "dialog") {
        // Many questions: a banner here, the form in a dialog.
        node.classList.add("ag-q-banner");
        const status = el("div", "ag-q-banner-line");
        const count = () => {
          const done = it.questions.filter((q) => questionAnswered(q, draft)).length;
          status.textContent = `${it.questions.length} questions${done ? ` · ${done} answered` : ""}`;
        };
        count();
        draft.onChange = count;
        node.append(status);
        actions.append(button("Answer", "ag-btn small primary ag-q-open", () => openQuestionForm(it)), skip);
      } else {
        const fields = questionFields(it, draft, null, false);
        node.append(fields);
        actions.append(
          button("Submit", "ag-btn small primary", () => submitQuestion(it, draft, node)),
          skip
        );
        node.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submitQuestion(it, draft, node);
          }
        });
      }
      node.append(actions);
      return node;
    }

    renderBrowserHandoff(it) {
      const node = el("div", `ag-card ag-browser-handoff s-${it.status}`);
      node.dataset.itemId = it.id;
      const activity = Array.isArray(it.activity) ? it.activity.filter((line) => typeof line === "string" && line.trim()) : [];
      if (it.status !== "pending") {
        const done = it.status === "done";
        const label = done ? "Handed back" : "Cancelled";
        if (!activity.length) {
          node.classList.add("done");
          node.append(icon(done ? "check" : "cross", `ag-ico ${done ? "ag-st-ok" : "ag-st-err"}`), el("span", "ag-card-line", label));
          return node;
        }
        const head = el("div", "ag-card-head");
        head.append(icon(done ? "check" : "cross", `ag-ico ${done ? "ag-st-ok" : "ag-st-err"}`), el("span", "ag-card-title", label));
        node.append(head);
        const key = `bh:${it.id}`;
        const block = el("div", `ag-page-raw${this.expanded.has(key) ? " open" : ""}`);
        const toggle = button(`${activity.length} ${activity.length === 1 ? "action" : "actions"}`, "ag-btn tiny ag-page-raw-toggle", (event) => {
          event.stopPropagation();
          this.toggle(key, block);
        });
        const list = el("div", "ag-page-raw-body ag-browser-activity");
        for (const line of activity) list.append(el("div", null, line));
        block.append(toggle, list);
        node.append(block);
        return node;
      }
      const head = el("div", "ag-card-head");
      head.append(icon("globe"), el("span", "ag-card-title", it.message || "The agent needs the browser"));
      node.append(head);
      const actions = el("div", "ag-card-actions");
      actions.append(
        button("Open browser", "ag-btn small", (event) => {
          event.stopPropagation();
          void openBrowserView(it.threadId);
        }),
        button("Hand back", "ag-btn small primary", async (event) => {
          event.stopPropagation();
          for (const x of actions.querySelectorAll("button")) x.disabled = true;
          try {
            await api("POST", `/threads/${encodeURIComponent(it.threadId)}/browser/control`, { action: "handBack" });
          } catch (err) {
            notice(err.message);
            for (const x of actions.querySelectorAll("button")) x.disabled = false;
          }
        })
      );
      node.append(actions);
      return node;
    }

    /** settings_show: the settings dialogs' own rows, lent to the chat (settings-ui.js), so they work here too. */
    renderSettings(it) {
      const node = el("div", "ag-card ag-settings-card");
      node.dataset.itemId = it.id;
      if (it.title) {
        const head = el("div", "ag-card-head");
        head.append(icon("gear"), el("span", "ag-card-title", it.title));
        node.append(head);
      }
      const body = el("div");
      const { missing } = window.scribeSettingsUI.lend(body, it.ids);
      node.append(body);
      if (missing.length) node.append(el("div", "ag-muted", missing.length === it.ids.length ? "These settings are no longer in Scribe." : `Not found any more: ${missing.join(", ")}`));
      return node;
    }

    /**
     * vault_show (#1049): a protected value for the user's eyes. The item holds only its id; the value
     * comes from the user-only reveal route on the first click and stays blurred until clicked.
     */
    renderSecret(it) {
      const node = el("div", "ag-card ag-secret-card");
      node.dataset.itemId = it.id;
      const head = el("div", "ag-card-head");
      head.append(icon("shield"), el("span", "ag-card-title", it.hint));
      if (it.fragmentKind && it.fragmentKind !== it.hint) head.append(el("span", "ag-muted", it.fragmentKind));
      node.append(head);
      if (it.note) node.append(el("div", "ag-secret-note", it.note));
      const row = el("div", "ag-secret-row");
      const value = el("button", "ag-secret-value blurred", "••••••••••••");
      value.type = "button";
      value.setAttribute("aria-label", "Reveal");
      // It blurs and reveals itself; the board's protected spans (#1046) leave it alone.
      value.dataset.scribeProtectSkip = "";
      let loaded = null;
      const load = async () => {
        if (loaded !== null) return loaded;
        const res = await fetch(`/api/vault/${encodeURIComponent(it.fragment)}/value`);
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error || `Reveal failed (${res.status})`);
        loaded = data.value;
        return loaded;
      };
      value.addEventListener("click", async () => {
        try {
          value.textContent = await load();
          const hide = !value.classList.contains("blurred");
          value.classList.toggle("blurred", hide);
          value.setAttribute("aria-label", hide ? "Reveal" : "Hide");
        } catch (err) {
          value.replaceWith(el("span", "ag-muted", err.message));
          copy.remove();
        }
      });
      const copy = button(icon("copy"), "ag-icon-btn small", async () => {
        try {
          await navigator.clipboard.writeText(await load());
          notice("Copied");
        } catch (err) {
          notice(err.message);
        }
      }, "Copy");
      row.append(value, copy);
      node.append(row);
      return node;
    }

    /** page_ask: the user answers on a form page; its submit event resumes the turn. */
    renderPageQuestion(it) {
      const node = el("div", `ag-card ag-question ag-page-ask s-${it.status}`);
      node.dataset.itemId = it.id;
      const pageTitle = app()?.resolvePages?.([it.page.key])?.[it.page.key]?.title || it.page.title;
      const open = (event) => app()?.openLink(it.page.key, event, { mode: "peek" });
      const pageLink = el("a", "ag-board-link", pageTitle);
      pageLink.tabIndex = 0;
      const onOpen = (event) => {
        if (event.type === "auxclick" && event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        open(event);
      };
      pageLink.addEventListener("click", onOpen);
      pageLink.addEventListener("auxclick", onOpen);
      if (it.status !== "pending") {
        cardNotes.delete(`ask:${it.id}`);
        node.classList.add("done");
        const answered = it.status === "answered";
        const text = answered ? "Answered on " : it.status === "skipped" ? "Skipped · " : "Not answered · ";
        const line = el("span", "ag-card-line");
        line.append(text, pageLink);
        node.append(icon(answered ? "check" : "cross", `ag-ico ${answered ? "ag-st-ok" : "ag-st-err"}`), line);
        return node;
      }
      const head = el("div", "ag-card-head");
      head.append(icon("question"), el("span", "ag-card-title", it.title || "The agent needs your answer"));
      node.append(head);
      const body = el("div", "ag-q-prompt");
      body.append("Answer on ", pageLink, ". The agent carries on when you submit it.");
      node.append(body);
      const note = keepNote(el("input", "ag-input small"), `ask:${it.id}`);
      note.placeholder = "Note for the agent (for Skip)";
      const actions = el("div", "ag-card-actions");
      actions.append(
        button("Open", "ag-btn small primary", (event) => open(event)),
        button("Skip", "ag-btn small", async () => {
          await api("POST", `/questions/${encodeURIComponent(it.requestId)}`, { skip: true, reason: note.value.trim() || undefined }).catch((err) => notice(err.message));
        })
      );
      node.append(note, actions);
      return node;
    }

    renderPlan(it) {
      const node = el("div", `ag-card ag-plan s-${it.status}`);
      node.dataset.itemId = it.id;
      const head = el("div", "ag-card-head");
      head.append(icon("todo"), el("span", "ag-card-title", it.title || "Plan"));
      if (it.status !== "pending") head.append(el("span", `ag-tag ${it.status === "accepted" ? "ok" : ""}`, it.status === "accepted" ? "Accepted" : it.status === "rejected" ? "Changes requested" : "Proposed"));
      node.append(head);
      const body = el("div", "ag-md ag-plan-body");
      R.renderMarkdown(body, it.text, mdCtx);
      node.append(body);
      if (it.status !== "pending") cardNotes.delete(`plan:${it.id}`);
      else {
        const note = keepNote(el("textarea", "ag-input small"), `plan:${it.id}`);
        note.rows = 2;
        note.placeholder = "Notes for the implementation, or what should change";
        const actions = el("div", "ag-card-actions");
        actions.append(
          button("Accept and build", "ag-btn small primary", () => api("POST", `/threads/${encodeURIComponent(it.threadId)}/plans/${encodeURIComponent(it.id)}`, { accepted: true, note: note.value }).catch((err) => notice(err.message))),
          button("Request changes", "ag-btn small", () => api("POST", `/threads/${encodeURIComponent(it.threadId)}/plans/${encodeURIComponent(it.id)}`, { accepted: false, note: note.value }).catch((err) => notice(err.message)))
        );
        node.append(note, actions);
      }
      return node;
    }

    /** A plan usage limit stopped the turn (#78): go on once it resets, or leave it. */
    renderUsageLimit(it) {
      const node = el("div", `ag-card ag-limit s-${it.status}`);
      node.dataset.itemId = it.id;
      const head = el("div", "ag-card-head");
      head.append(icon("clock"), el("span", "ag-card-title", "Usage limit hit"), el("span", "ag-muted", `Resets ${R.finishTime(it.resetsAt)}`));
      const tag = it.switched && it.status === "resumed" ? `Continued on ${it.switched}` : { queued: "Continues after reset", resumed: "Continued", dismissed: "Dismissed", expired: "Went on" }[it.status];
      if (tag) head.append(el("span", `ag-tag ${it.status === "resumed" ? "ok" : ""}`, tag));
      node.append(head);
      if (it.status === "pending" || it.status === "queued") node.append(limitButtons(it.threadId, it.id, it.status, null, it.switchTo));
      return node;
    }

    renderTodos(it) {
      const node = el("div", "ag-todos");
      node.dataset.itemId = it.id;
      const done = it.todos.filter((t) => t.status === "completed").length;
      const head = el("div", "ag-todos-head");
      head.append(icon("todo"), el("span", null, `Todos ${done}/${it.todos.length}`));
      node.append(head);
      for (const todo of it.todos) {
        const row = el("div", `ag-todo ${todo.status}`);
        row.append(el("span", "ag-todo-box", todo.status === "completed" ? "✓" : todo.status === "in_progress" ? "•" : ""), el("span", null, todo.content));
        node.append(row);
      }
      return node;
    }

    renderTurnFooter(turn, items) {
      const foot = el("div", `ag-turn-foot s-${turn.status}`);
      if (turn.status === "running") {
        const waiting = items.some((it) => (it.kind === "approval" || it.kind === "question" || it.kind === "plan" || it.kind === "component" || it.kind === "browser_handoff") && it.status === "pending");
        foot.append(el("span", "ag-spin"), el("span", "ag-foot-label", waiting ? "Waiting for you" : "Working"), elapsed(turn.startedAt));
        foot.append(button(icon("stop"), "ag-btn tiny", () => this.stop(), "Stop", false));
        return foot;
      }
      const parts = el("span", "ag-foot-meta");
      if (turn.status === "error") parts.append(el("span", "ag-st-err", "Failed"));
      else if (turn.status === "cancelled") parts.append(el("span", "ag-muted", "Stopped"));
      if (turn.endedAt) {
        parts.append(el("span", null, R.duration(turn.endedAt - turn.startedAt)));
        parts.append(finishStamp(turn.endedAt));
      }
      const usage = turn.usage || {};
      if (usage.plan?.length) parts.append(el("span", null, usage.plan.map((w) => `${planPct(w.used)} of ${planWindowShort(w)}`).join(" · ")));
      else if (usage.costUsd !== undefined) {
        const label = `${usage.costPartial ? "Partial" : usage.estimatedCostUsd !== undefined ? "Estimated" : usage.reportedCostUsd !== undefined ? "Provider-reported" : "Recorded"} $${usage.costUsd.toFixed(usage.costUsd < 0.1 ? 3 : 2)}`;
        const cost = el("span", null, label);
        const detail = () => (usage.costRecords || []).map((r) => {
          const rates = r.rate.rates ? Object.entries(r.rate.rates).map(([key, price]) => `${key}: $${price}`).join(", ") : "No prices";
          const timing = r.timing ? `\nMessage ended ${new Date(r.timing.endedAt).toISOString()}; HTTP attempt timing unavailable` : "";
          const tariff = r.tariff ? `\nTariff unresolved · ${r.tariff.profile.id} · reviewed ${new Date(r.tariff.profile.verifiedAt).toLocaleDateString()}${Date.now() - r.tariff.profile.verifiedAt > 30 * 86400000 ? "; review prices" : ""}\nCalendar ${r.tariff.profile.calendar.id} (${r.tariff.profile.calendar.coverageFrom} to ${r.tariff.profile.calendar.coverageTo}, end excluded); holiday timezone unconfirmed${r.tariff.observedWindow ? "\nObserved window: " + r.tariff.observedWindow + "; boundary: " + r.tariff.boundary : ""}${r.tariffCandidatesUsd ? "\nReviewed rate candidates: $" + r.tariffCandidatesUsd.lower.toFixed(6) + "–$" + r.tariffCandidatesUsd.upper.toFixed(6) + "; catalog estimate retained" : ""}` : "";
          return `${r.rate.provider}/${r.rate.model} · ${r.rate.origin} · ${rates} per 1M tokens\n${r.rate.endpoint || ""}\n${r.rate.updatedAt ? "Entered " + new Date(r.rate.updatedAt).toLocaleDateString() + (Date.now() - r.rate.updatedAt > 30 * 86400000 ? "; review prices" : "") : "Verification date unknown"}${r.rate.origin === "catalog" ? "; tariff discounts not applied" : ""}${timing}${tariff}${r.missing.length ? "\n" + r.missing.join("; ") : ""}`;
        }).join("\n\n") || (usage.billingSource ? `${claudeSourceLabel(usage.billingSource)}\nSDK estimate; actual charges and credit balances unavailable.${usage.costPartial ? "\nAccounting baseline or result unavailable; totals may be incomplete." : ""}` : usage.reportedCostUsd !== undefined ? "Amount supplied by the provider adapter." : "Recorded cost; rate and origin unavailable.");
        cost.setAttribute("aria-description", detail());
        bindHoverTip(cost, () => noteTip(detail()));
        parts.append(cost);
      }
      if (usage.outputTokens) parts.append(el("span", null, `${fmtTokens((usage.inputTokens || 0) + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0))} in · ${fmtTokens(usage.outputTokens)} out`));
      parts.append(el("span", "ag-muted", modelLabel(S.threads.get(turn.threadId)?.provider, turn.model)));
      foot.append(parts);
      if (turn.page?.after) {
        foot.append(el("span", "ag-grow"));
        const pageBtn = button(
          "",
          `ag-page-chip${turn.page.reverted ? " reverted" : ""}`,
          async () => {
            if (turn.page.reverted) return;
            if (!(await app().confirm(`Put “${turn.page.title}” back to how it was before this turn?`, "Revert"))) return;
            const res = await api("POST", `/threads/${encodeURIComponent(turn.threadId)}/turns/${encodeURIComponent(turn.id)}/revert-page`).catch((err) => ({ ok: false, error: err.message }));
            if (!res.ok) notice(res.error || "Could not revert the page");
          },
          turn.page.reverted ? "Reverted" : "Undo this turn's page edit"
        );
        pageBtn.append(icon("page"), el("span", null, turn.page.reverted ? "Page reverted" : "Page edited"));
        if (!turn.page.reverted) pageBtn.append(icon("revert"));
        foot.append(pageBtn);
      }
      const files = turn.files || [];
      if (files.length) {
        const added = files.reduce((a, f) => a + (f.added || 0), 0);
        const removed = files.reduce((a, f) => a + (f.removed || 0), 0);
        const changes = el("div", `ag-changes${turn.reverted ? " reverted" : ""}`);
        const top = button("", "ag-changes-head", () => openDiff({ kind: "turn", threadId: turn.threadId, turnId: turn.id }), "Review diff");
        top.append(icon("diff"), el("span", null, `${turn.reverted ? "Reverted · " : ""}${files.length} file${files.length === 1 ? "" : "s"} changed`), R.counts(added, removed), el("span", "ag-grow"), el("span", "ag-link", "Review"));
        changes.append(top);
        const list = el("div", "ag-changes-list");
        for (const f of files.slice(0, 12)) {
          const row = button("", "ag-change-row", () => openDiff({ kind: "turn", threadId: turn.threadId, turnId: turn.id, path: f.path }));
          row.append(el("span", `ag-fstat s-${f.status}`, f.status), el("span", "ag-fname", R.basename(f.path)), el("span", "ag-fdir", R.dirname(f.path)), R.counts(f.added, f.removed));
          row.dataset.tooltip = f.path;
          list.append(row);
        }
        if (files.length > 12) list.append(el("div", "ag-muted small ag-pad-x", `and ${files.length - 12} more`));
        changes.append(list);
        const wrap = el("div", "ag-turn-end");
        wrap.append(changes, foot);
        return wrap;
      }
      return foot;
    }

    /* ----- live updates ----- */

    onThread(thread, prev) {
      if (!prev || prev.title !== thread.title || prev.scope?.ref !== thread.scope?.ref || prev.stats?.files !== thread.stats?.files || prev.stats?.added !== thread.stats?.added || prev.stats?.removed !== thread.stats?.removed) this.renderHeader();
      if (!prev || prev.status !== thread.status || prev.mode !== thread.mode || JSON.stringify(prev.custom) !== JSON.stringify(thread.custom) || prev.model !== thread.model || prev.effort !== thread.effort || prev.cwd !== thread.cwd || prev.approval !== thread.approval || prev.queued !== thread.queued || prev.background !== thread.background || JSON.stringify(prev.worktree) !== JSON.stringify(thread.worktree) || prev.stats?.turns !== thread.stats?.turns || JSON.stringify(prev.effectivePermissions) !== JSON.stringify(thread.effectivePermissions)) {
        this.renderComposerBar();
        if (prev && prev.cwd !== thread.cwd) this.renderHeader();
      }
      if (prev?.scheduled?.at !== thread.scheduled?.at || prev?.scheduled?.message !== thread.scheduled?.message) this.renderScheduleDock();
      // Status can change without a turn event; keep the current-step dot orange or green to match.
      if (prev && prev.status !== thread.status) this.markLatest();
      if (thread.unread && this.visible()) api("POST", `/threads/${encodeURIComponent(thread.id)}/read`).catch(() => undefined);
    }

    onItem(item, isNew) {
      if (isNew && item.kind === "user" && item.turnId === null) this.stick = true;
      if (this.shown()) {
        this.dirtyTurns.add(itemGroupKey(item));
        // A queued message that starts a turn or is steered into one leaves the queued group.
        if ((isNew && item.turnId) || item.kind === "user") this.dirtyTurns.add("pending");
        this.schedule();
      } else this.stale = true;
      if (item.kind === "user") this.renderContext();
      this.refreshContextMeter();
    }

    onTurn(turn) {
      if (this.shown()) {
        this.dirtyTurns.add(turn.id);
        this.schedule();
      } else this.stale = true;
      this.refreshContextMeter();
      // The strip's run clock starts from the running turn, which can arrive after the thread's status.
      if (this.status && turn.status === "running" && !this.status.querySelector(".ag-clock")) this.renderComposerBar();
    }

    /** Redraw the context meter when its reading changed; streaming items come in bursts, so at most twice a second. */
    refreshContextMeter() {
      if (this.ctxTimer) return;
      this.ctxTimer = setTimeout(() => {
        this.ctxTimer = null;
        if (!this.ctxMeter?.isConnected) return;
        const next = contextMeter(this);
        if (next._sig === this.ctxMeter._sig) return;
        this.ctxMeter.replaceWith(next);
        this.ctxMeter = next;
      }, 500);
    }

    onDelta(item) {
      if (!this.shown()) {
        this.stale = true;
        return;
      }
      const node = this.transcript.querySelector(`[data-item-id="${item.id}"]`);
      if (!node) {
        this.dirtyTurns.add(itemGroupKey(item));
        this.schedule();
        return;
      }
      // Thinking/text streams skip a full re-render; restore the orange last-step if it went green too soon.
      const wrap = node.closest(".ag-turn");
      if (wrap?.classList.contains("latest") && this.turnIsLive(item.turnId || wrap.dataset.turn)) wrap.classList.add("running");
      if (item.kind === "reasoning") {
        const prev = node.querySelector(".ag-reason-preview");
        if (prev) prev.textContent = lastLine(item.text);
      }
      if (this.mdTimers.has(item.id)) return;
      this.mdTimers.set(
        item.id,
        setTimeout(() => {
          this.mdTimers.delete(item.id);
          const target = item.kind === "reasoning" ? node.querySelector(".ag-reason-body") : node;
          // A collapsed thought renders when it is opened.
          if (target && target.isConnected && !lazyBodies.has(node)) {
            const stick = this.stick;
            R.renderMarkdownStream(target, item.text, mdCtx);
            // The step in the page shows this text now: a turn drawn again before the next item event keeps it.
            const had = this.itemNodes.get(item.id);
            if (had?.node === node) had.sig = itemSig(item, NO_CHILDREN);
            if (stick) this.scrollToEnd();
          }
        }, 70)
      );
    }

    schedule() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.flush();
      });
    }

    flush() {
      const t = this.thread();
      const detail = t && S.details.get(t.id);
      if (!detail) return;
      if (this.stale || !this.shown()) {
        // Hidden since the turn was marked, or a whole redraw is owed: draw all of it (now or when shown).
        this.renderTranscript();
        return;
      }
      const keys = new Set(this.dirtyTurns);
      this.dirtyTurns.clear();
      if (this.transcript.querySelector(".ag-empty")) {
        this.renderTranscript();
        return;
      }
      const stick = this.stick;
      const groups = this.groups(detail);
      for (const key of keys) {
        const group = groups.find((g) => g.key === key);
        const host = this.groupHost(key);
        const existing = host.querySelector(`.ag-turn[data-turn="${key}"]`);
        if (!group) {
          existing?.remove();
          continue;
        }
        const fresh = this.renderGroup(group);
        const known = existing && new Set([...existing.querySelectorAll("[data-item-id]")].map((n) => n.dataset.itemId));
        // The turn stays in the page and takes what changed: a replaced step loses its hover and blinks (#443).
        const live = existing ? window.scribeMorph(existing, fresh, { atomic: isItemNode }) : fresh;
        if (!existing) {
          const idx = groups.indexOf(group);
          const nextGroup = groups.slice(idx + 1).map((g) => host.querySelector(`.ag-turn[data-turn="${g.key}"]`)).find(Boolean);
          if (nextGroup) nextGroup.before(fresh);
          else host.append(fresh);
        }
        this.adoptItemNodes(live);
        this.markEntering(live, known);
      }
      this.markLatest();
      this.measureUserMessages();
      this.updateQueueDock();
      if (stick) this.scrollToEnd();
      if (this.helpersBusy) this.renderHelperDock();
    }

    /** Only newly inserted rows request the shared one-shot entry. */
    markEntering(root, known) {
      for (const node of root.querySelectorAll("[data-item-id]")) {
        if (known?.has(node.dataset.itemId) || node.hasAttribute("data-fx-enter") || node.parentElement?.closest("[data-fx-enter]")) continue;
        window.scribeMotion.enter(node);
      }
    }

    bottomDist() {
      const el = this.scroll;
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    }

    updateScrollFade() {
      if (this.variant === "dock") this.scroll.classList.toggle("scrolled", this.scroll.scrollTop > 0);
    }

    /** The queue dock slides away while you read further up, and comes back at the bottom. */
    updateQueueDock() {
      const dock = this.queueDock;
      const has = this.queueList.childElementCount > 0;
      dock.classList.toggle("has", has);
      this.scroll.classList.toggle("queued", has);
      // Line up with the transcript, which the scrollbar narrows.
      if (has) dock.style.paddingRight = `${this.scroll.offsetWidth - this.scroll.clientWidth}px`;
      // Stay visible while pinned: opening the dock leaves you about its own height from the
      // bottom, which used to look like "scrolled up" and hide it for good.
      if (!has || this.stick || this.stickAnim) this.queueShown = true;
      else {
        const dist = this.bottomDist();
        const qh = Math.max(this.queueList.scrollHeight, this.queueList.offsetHeight);
        if (this.queueShown && dist > qh + STICK_PX) this.queueShown = false;
        else if (!this.queueShown && dist < STICK_PX) this.queueShown = true;
      }
      dock.classList.toggle("away", !this.queueShown);
    }

    /** Snap when opening a thread or resizing the sidebar; otherwise a critically damped spring follows the bottom. */
    scrollToEnd(instant) {
      const el = this.scroll;
      if (!el) return;
      this.stick = true;
      // New content or a resize: the running spring reads the bottom again on its next frame.
      this.stickTarget = -1;
      const max = () => Math.max(0, el.scrollHeight - el.clientHeight);
      const reduce = instant || document.body.classList.contains("resizing-side") || !window.scribeMotion.enabled();
      if (reduce) {
        this.stopStickAnim();
        this.jumpScroll(max());
        return;
      }
      if (this.stickAnim || max() - el.scrollTop <= 0.5) return;
      const omega = 4.6 / (STICK_SPRING_MS / 1000);
      this.stickY = el.scrollTop;
      let last = performance.now();
      const tick = (now) => {
        if (!this.stick) {
          this.stopStickAnim();
          return;
        }
        if (document.body.classList.contains("resizing-side")) {
          this.scrollToEnd(true);
          return;
        }
        const dt = Math.min(0.05, Math.max(0, now - last) / 1000);
        last = now;
        // Reading scrollHeight every frame forces a layout before the turn's own DOM writes.
        if (this.stickTarget < 0) this.stickTarget = max();
        const target = this.stickTarget;
        // Something else moved the scroll (a snap, a layout change): carry on from there.
        if (Math.abs(el.scrollTop - this.stickY) > 2) this.stickY = el.scrollTop;
        this.stickV += (omega * omega * (target - this.stickY) - 2 * omega * this.stickV) * dt;
        this.stickY = Math.min(target, this.stickY + this.stickV * dt);
        if (this.stickY >= target) this.stickV = Math.min(this.stickV, 0);
        // Caught up: the sub-pixel tail would only repaint the transcript. New content starts it again.
        if (target - this.stickY < 1 && Math.abs(this.stickV) < 20) {
          this.jumpScroll(target);
          this.stopStickAnim();
          return;
        }
        // Only whole device pixels move the view; skip frames that would not.
        const dpr = window.devicePixelRatio || 1;
        const top = Math.round(this.stickY * dpr) / dpr;
        if (Math.abs(top - el.scrollTop) * dpr >= 1) this.jumpScroll(top);
        this.stickAnim = requestAnimationFrame(tick);
      };
      this.stickAnim = requestAnimationFrame(tick);
    }

    jumpScroll(top) {
      this.stickLock = true;
      this.scroll.scrollTop = top;
      this.updateScrollFade();
      this.stickLock = false;
    }

    stopStickAnim() {
      this.stickV = 0;
      if (!this.stickAnim) return;
      cancelAnimationFrame(this.stickAnim);
      this.stickAnim = 0;
    }

    /* ----- composer ----- */

    buildComposer() {
      const box = el("div", "ag-composer");
      this.ctxRow = el("div", "ag-ctx");
      this.input = el("textarea", "ag-textarea");
      this.input.rows = 1;
      this.input.placeholder = this.variant === "dock" ? "Ask or make a change…" : "Message the agent…";
      this.input.addEventListener("input", () => {
        if (this.protectPending) this.hideProtect();
        this.syncInline();
        this.autosize();
        this.updatePicker();
        this.warm();
        this.syncComposerDraft();
      });
      this.input.addEventListener("keydown", (event) => this.onKey(event));
      this.input.addEventListener("keyup", (event) => {
        if (!/^(Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down))$/.test(event.key)) return;
        // Up/down already moved the picker highlight on keydown; refreshing would reset it.
        if (!this.slash.hidden && (event.key === "ArrowUp" || event.key === "ArrowDown")) return;
        this.snapSelection(event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "Home" || event.key === "PageUp" ? -1 : 1);
        this.updatePicker();
      });
      this.input.addEventListener("click", () => {
        this.snapSelection(0);
        this.updatePicker();
      });
      this.input.addEventListener("scroll", () => {
        if (this.inputMarks) this.inputMarks.scrollTop = this.input.scrollTop;
      });
      // Inline mentions are drawn as pills behind the text, in a layer that wraps like the textarea.
      this.inputWrap = el("div", "ag-input-wrap");
      this.inputMarks = el("div", "ag-input-marks");
      this.inputMarks.ariaHidden = "true";
      this.inputMarks.hidden = true;
      this.inputWrap.append(this.inputMarks, this.input);
      this.input.addEventListener("paste", (event) => this.onPaste(event));
      this.input.addEventListener("focus", () => {
        this.renderContext();
        this.warm();
        // Returning from Manage skills also updates a previously hidden Skills pill.
        const before = JSON.stringify(S.scribeSkills || null);
        void loadScribeSkills(true).then(() => {
          if (JSON.stringify(S.scribeSkills || null) !== before) this.renderComposerBar();
        });
      });
      this.bar = el("div", "ag-bar");
      window.scribeAudio.notice = notice;
      this.audioComposer = window.scribeAudio.bindComposer(this);
      this.slash = el("div", "ag-slash");
      this.slash.hidden = true;
      // The send button sits beside the input. The dock places it and the settings bar itself;
      // the sidebar and full window put a strip under the input with the run status and the settings.
      this.sendSlot = el("div", "ag-send-slot");
      this.forkNote = el("div", "ag-fork-note");
      this.forkNote.hidden = true;
      // Protected values in a message about to be sent (#1048): send them as tokens or as typed.
      this.protectNote = el("div", "ag-fork-note ag-protect-note");
      this.protectNote.hidden = true;
      // Working helpers of this thread, above the input.
      this.helperDock = el("div", "ag-helpers");
      this.helperDock.hidden = true;
      this.helperApprovals = el("div", "ag-helper-approvals");
      this.helperApprovals.hidden = true;
      // Running plugin tasks this thread started.
      this.taskDock = el("div", "ag-helpers ag-tasks");
      this.taskDock.hidden = true;
      // A continuation the agent scheduled with thread_schedule (#1064).
      this.scheduleDock = el("div", "ag-helpers ag-schedule");
      this.scheduleDock.hidden = true;
      this.dictationLive = el("div", "ag-dictation-live");
      this.dictationLive.hidden = true;
      this.dictationLive.setAttribute("aria-live", "polite");
      box.append(this.slash, this.helperApprovals, this.helperDock, this.taskDock, this.scheduleDock, this.forkNote, this.protectNote, this.dictationLive, this.ctxRow);
      if (this.floating) {
        box.append(this.inputWrap);
      } else {
        const row = el("div", "ag-compose-row");
        row.append(this.inputWrap, this.sendSlot);
        this.status = el("span", "dock-status");
        const strip = el("div", "ag-compose-bar");
        strip.append(this.status, this.bar);
        box.append(row, strip);
      }
      // Files dropped anywhere on the composer are attached; the outline shows where a drop lands.
      let dragDepth = 0;
      const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
      box.addEventListener("dragenter", (event) => {
        if (!hasFiles(event)) return;
        dragDepth += 1;
        box.classList.add("drop-target");
      });
      box.addEventListener("dragleave", () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (!dragDepth) box.classList.remove("drop-target");
      });
      box.addEventListener("dragover", (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      });
      box.addEventListener("drop", (event) => {
        dragDepth = 0;
        box.classList.remove("drop-target");
        const files = [...(event.dataTransfer?.files || [])];
        if (!files.length) return;
        event.preventDefault();
        this.addFiles(files);
        this.focus();
      });
      return box;
    }

    /**
     * Ask the daemon to start the provider before the message is sent: the process, the session, and
     * the model options take seconds, which would otherwise all come after Enter. Repeats only when
     * the settings change or a minute has passed.
     */
    warm() {
      const s = this.settings();
      const t = this.thread();
      if (t && t.status !== "idle") return;
      const key = JSON.stringify([this.threadId || `draft:${this.variant}`, s.provider, s.model, s.effort, s.modelParams, s.mode, s.custom?.id, s.web, s.cwd, s.scope, s.useWorktree]);
      const now = Date.now();
      if (this.lastWarm && this.lastWarm.key === key && now - this.lastWarm.at < 60_000) return;
      this.lastWarm = { key, at: now };
      if (t) {
        api("POST", `/threads/${encodeURIComponent(t.id)}/warm`).catch(() => undefined);
      } else {
        api("POST", "/warm", { provider: s.provider, model: s.model, effort: s.effort, modelParams: s.modelParams, mode: s.mode, customMode: s.custom?.id ?? null, approval: s.approval, web: s.web, cwd: s.cwd, scope: s.scope, useWorktree: Boolean(s.useWorktree) }).catch(() => undefined);
      }
    }

    /**
     * Size the composer to its text without collapsing it to one line first.
     * height:auto on the live field shrinks the flex chat, which grows the transcript
     * pane and clamps scrollTop; stick-to-bottom then springs back from that snap.
     */
    autosize() {
      const node = this.input;
      if (!node) return;
      this.renderMarks();
      const max = this.variant === "full" ? 320 : 220;
      const sizer = this.inputSizer?.isConnected ? this.inputSizer : (this.inputSizer = this.makeInputSizer());
      const width = node.offsetWidth;
      if (width) sizer.style.width = `${width}px`;
      sizer.value = node.value;
      const needed = sizer.scrollHeight;
      const next = `${Math.min(max, needed)}px`;
      node.style.overflowY = needed > max ? "auto" : "hidden";
      if (node.style.height === next) return;
      const pinned = this.stick;
      node.style.height = next;
      if (pinned) this.jumpScroll(Math.max(0, this.scroll.scrollHeight - this.scroll.clientHeight));
    }

    makeInputSizer() {
      const sizer = el("textarea", this.input.className);
      sizer.rows = 1;
      sizer.tabIndex = -1;
      sizer.ariaHidden = "true";
      sizer.style.position = "absolute";
      sizer.style.left = "0";
      sizer.style.top = "0";
      sizer.style.height = "auto";
      sizer.style.maxHeight = "none";
      sizer.style.overflow = "hidden";
      sizer.style.visibility = "hidden";
      sizer.style.pointerEvents = "none";
      this.input.parentElement.append(sizer);
      return sizer;
    }

    renderContext() {
      // Chip, file, paste and voice changes also reach here. Run after the composer update finishes.
      const key = this.threadId || this.draft;
      const content = this.composerContent();
      const value = JSON.stringify(content && { text: content.text, mentions: content.mentions, files: content.attachments.map((f) => f.name) });
      if (this.composerSnapshot?.key === key && this.composerSnapshot.value !== value) {
        queueMicrotask(() => { if ((this.threadId || this.draft) === key) this.syncComposerDraft(); });
      }
      this.composerSnapshot = { key, value };
      const row = this.ctxRow;
      if (!row) return;
      row.replaceChildren();
      if (this.planOn()) {
        const chip = el("span", "ag-chip small mode-plan");
        chip.append(icon("todo"), el("span", null, "Plan"));
        chip.append(button(icon("close"), "ag-chip-x", () => this.setPlan(false), "Remove plan"));
        row.append(chip);
      }
      this.mentions.forEach((chip, index) => {
        if (chip.inline) return;
        const node = el("span", "ag-chip small");
        node.dataset.tooltip = chipTitle(chip);
        node.append(icon(chipIcon(chip)), el("span", null, chipLabel(chip)));
        node.append(button(icon("close"), "ag-chip-x", (event) => {
          event.stopPropagation();
          this.mentions.splice(index, 1);
          this.renderContext();
        }, "Remove"));
        row.append(node);
      });
      this.attachments.forEach((file, index) => {
        const chip = fileChip(file, () => window.scribePreview?.open(this.attachments, index));
        chip.append(button(icon("close"), "ag-chip-x", (event) => {
          event.stopPropagation();
          const [gone] = this.attachments.splice(index, 1);
          if (gone?.url) URL.revokeObjectURL(gone.url);
          this.renderContext();
        }, "Remove"));
        row.append(chip);
      });
      row.hidden = !row.childElementCount;
    }

    /** True when this page is already the thread's scope or was attached on an earlier message. */
    pageInThread(tab) {
      if (!tab) return false;
      const s = this.settings();
      if (s.scope?.kind === "page" && s.scope.ref === tab.id) return true;
      const items = S.details.get(this.threadId)?.items || [];
      return items.some((it) => it.kind === "user" && !it.dropped && (it.context || []).some((c) => c.kind === "page" && c.id === tab.id));
    }

    /**
     * Items already mentioned inline in this message, which the picker leaves out. Ones attached
     * earlier in the thread stay pickable so the text can point at them; the daemon sends each once.
     */
    knownMentionKeys() {
      const keys = new Set();
      for (const chip of this.mentions) {
        const key = chip.inline && chipKey(chip);
        if (key) keys.add(key);
      }
      return keys;
    }

    /** The chips sent with text: the picked mentions, plus the current page for a bare @this. */
    composerContext(text = "") {
      const chips = [];
      const seen = new Set();
      const push = (chip) => {
        const key = chipKey(chip);
        if (key) {
          if (seen.has(key)) return;
          seen.add(key);
        }
        chips.push(chip);
      };
      for (const { inline, start, end, token, ...chip } of this.mentions) {
        if (chip.kind === "page" && this.pageInThread(chip)) continue;
        push(chip);
      }
      const tab = activeTab();
      if (tab && /(^|\s)@this(?=[\s.,;:!?]|$)/i.test(text) && !this.pageInThread(tab)) {
        push({ kind: "page", id: tab.id, key: tab.key, title: tab.title });
      }
      return chips;
    }

    /** A message taken back into the composer: chips whose text is still in it become inline again. */
    restoreContextChips(context) {
      const value = this.input?.value || "";
      this.mentions = Array.isArray(context)
        ? context.map((c) => (chipKey(c) && value.includes(mentionToken(c)) ? { ...c, inline: true, token: mentionToken(c), start: -1, end: -1 } : { ...c }))
        : [];
      this.inputPrev = null;
    }

    /* ----- inline mentions: picked items stay in the text as one unit, drawn as a pill ----- */

    inlineMentions() {
      return this.mentions.filter((c) => c.inline).sort((a, b) => a.start - b.start);
    }

    /** After an edit, move the inline mentions after it and drop the ones it cut into. */
    syncInline() {
      const prev = this.inputPrev ?? "";
      const next = this.input.value;
      this.inputPrev = next;
      if (prev === next) return;
      const caret = this.input.selectionEnd ?? next.length;
      const delta = next.length - prev.length;
      const shortest = Math.min(prev.length, next.length);
      // The caret sits after the inserted text, which tells where a repeated letter went in.
      let a = 0;
      while (a < shortest && prev[a] === next[a]) a++;
      a = Math.max(0, Math.min(a, caret - Math.max(0, delta)));
      let b = 0;
      while (b < shortest - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
      const cutEnd = prev.length - b;
      const gone = [];
      this.mentions = this.mentions.filter((chip) => {
        if (!chip.inline || chip.end <= a) return true;
        if (chip.start < cutEnd) {
          gone.push({ ...chip });
          return false;
        }
        chip.start += delta;
        chip.end += delta;
        return true;
      });
      // Undo puts a deleted mention's text back where it was: bring the mention back with it.
      const putBack = (this.inlineGone || []).filter((g) => g.start >= a && g.end <= next.length - b && next.slice(g.start, g.end) === g.token);
      for (const g of putBack) if (!this.mentions.some((c) => c.inline && c.start < g.end && c.end > g.start)) this.mentions.push(g);
      this.inlineGone = [...gone, ...(this.inlineGone || []).filter((g) => !putBack.includes(g))].slice(0, 8);
      if (this.mentionDismissed) {
        const at = this.mentionDismissed.start;
        const moved = at < a ? at : at >= cutEnd ? at + delta : null;
        this.mentionDismissed = moved === null ? null : { ...this.mentionDismissed, start: moved };
      }
      this.reconcileInline();
    }

    /** Text set by code (a restored draft, a failed send) carries no edits: find each mention's text again. */
    reconcileInline() {
      const value = this.input.value;
      this.inputPrev = value;
      const taken = [];
      for (const chip of this.inlineMentions()) {
        const token = chip.token || mentionToken(chip);
        chip.token = token;
        const free = (s) => !taken.some(([ts, te]) => s < te && s + token.length > ts);
        let start = value.slice(chip.start, chip.end) === token && free(chip.start) ? chip.start : -1;
        for (let from = 0; start < 0; ) {
          const found = value.indexOf(token, from);
          if (found < 0) break;
          if (free(found)) start = found;
          from = found + 1;
        }
        if (start < 0) {
          // Its text is gone: keep the item attached as an ordinary chip.
          delete chip.inline;
          delete chip.start;
          delete chip.end;
          delete chip.token;
          this.ctxStale = true;
          continue;
        }
        chip.start = start;
        chip.end = start + token.length;
        taken.push([chip.start, chip.end]);
      }
      if (this.ctxStale) {
        this.ctxStale = false;
        this.renderContext();
      }
    }

    /** Draw the pills: the same text as the textarea, see-through, with each mention marked. */
    renderMarks() {
      const marks = this.inputMarks;
      if (!marks) return;
      if (this.inputPrev !== this.input.value) this.reconcileInline();
      const inline = this.inlineMentions();
      this.inputWrap.classList.toggle("marked", inline.length > 0);
      if (!inline.length) {
        if (!marks.hidden) {
          marks.hidden = true;
          marks.replaceChildren();
        }
        return;
      }
      const cs = getComputedStyle(this.input);
      for (const prop of ["font", "letterSpacing", "wordSpacing", "tabSize", "paddingTop", "paddingBottom", "paddingLeft", "textIndent", "borderTopWidth", "borderLeftWidth"]) {
        marks.style[prop] = cs[prop];
      }
      // Leave room for the textarea's scrollbar, so both wrap at the same width.
      const bar = this.input.offsetWidth - this.input.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
      marks.style.paddingRight = `${parseFloat(cs.paddingRight) + Math.max(0, bar)}px`;
      const value = this.input.value;
      const parts = [];
      let at = 0;
      for (const chip of inline) {
        parts.push(value.slice(at, chip.start));
        parts.push(el("mark", "ag-input-mark", value.slice(chip.start, chip.end)));
        at = chip.end;
      }
      parts.push(`${value.slice(at)}\n`);
      marks.replaceChildren(...parts);
      marks.hidden = false;
      marks.scrollTop = this.input.scrollTop;
    }

    /** Keep the caret and selection edges out of a mention. dir -1/1 prefers its start/end, 0 the nearer one. */
    snapSelection(dir) {
      const inline = this.inlineMentions();
      if (!inline.length) return;
      const node = this.input;
      const s = node.selectionStart;
      const e = node.selectionEnd;
      const inside = (p) => inline.find((c) => p > c.start && p < c.end);
      if (s === e) {
        const c = inside(s);
        if (!c) return;
        const p = dir < 0 ? c.start : dir > 0 ? c.end : s - c.start <= c.end - s ? c.start : c.end;
        node.setSelectionRange(p, p);
        return;
      }
      const cs = inside(s);
      const ce = inside(e);
      if (cs || ce) node.setSelectionRange(cs ? cs.start : s, ce ? ce.end : e, node.selectionDirection);
    }

    /** Arrows step over a mention, Backspace and Delete remove all of it. True when the key was handled. */
    inlineKey(event) {
      if (event.altKey || event.metaKey || event.isComposing) return false;
      const inline = this.inlineMentions();
      if (!inline.length) return false;
      const node = this.input;
      const s = node.selectionStart;
      const e = node.selectionEnd;
      const back = event.key === "Backspace" || event.key === "ArrowLeft";
      if (event.key === "Backspace" || event.key === "Delete") {
        if (s !== e) {
          // Widen a selection that cuts into a mention, then let the key delete it.
          this.snapSelection(0);
          return false;
        }
        const chip = inline.find((c) => (back ? c.end === s : c.start === s));
        if (!chip) return false;
        event.preventDefault();
        node.setSelectionRange(chip.start, chip.end);
        if (!document.execCommand("delete")) {
          node.setRangeText("", chip.start, chip.end, "end");
          node.dispatchEvent(new Event("input"));
        }
        return true;
      }
      if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !event.ctrlKey) {
        const forward = node.selectionDirection === "backward" ? s : e;
        const anchor = node.selectionDirection === "backward" ? e : s;
        if (!event.shiftKey && s !== e) return false;
        const chip = inline.find((c) => (back ? c.end === forward : c.start === forward));
        if (!chip) return false;
        event.preventDefault();
        const to = back ? chip.start : chip.end;
        if (!event.shiftKey) node.setSelectionRange(to, to);
        else node.setSelectionRange(Math.min(anchor, to), Math.max(anchor, to), to < anchor ? "backward" : "forward");
        return true;
      }
      return false;
    }

    hidePicker() {
      this.slash.hidden = true;
      this.slash.classList.remove("loading");
      this.slash.removeAttribute("aria-busy");
      this.mentionOpen = null;
      this.mentionLoading = false;
      this.mentionGen += 1;
      clearTimeout(this.mentionTimer);
    }

    onPaste(event) {
      const files = [...(event.clipboardData?.files || [])];
      if (!files.length) return;
      // Office apps put a picture of the copied text beside the text itself: paste the text then.
      const text = event.clipboardData.getData("text/plain");
      if (text.trim() && files.every((f) => f.type.startsWith("image/"))) return;
      event.preventDefault();
      this.addFiles(files);
    }

    /** Attach pasted or dropped files, within the limits the daemon applies too. */
    addFiles(files) {
      for (const file of files) {
        const image = file.type.startsWith("image/");
        const max = image ? FILE_LIMITS.image : FILE_LIMITS.file;
        if (this.attachments.length >= FILE_LIMITS.count) return notice(`Up to ${FILE_LIMITS.count} files per message`);
        if (file.size > max) {
          notice(`${file.name || "That file"} is too big: ${image ? "images" : "files"} must be under ${max / 1024 / 1024} MB`);
          continue;
        }
        const total = this.attachments.reduce((sum, f) => sum + f.size, 0);
        if (total + file.size > FILE_LIMITS.total) {
          notice(`A message's files must add up to under ${FILE_LIMITS.total / 1024 / 1024} MB`);
          continue;
        }
        const entry = {
          name: file.name || (image ? `pasted.${(file.type.split("/")[1] || "png").replace("jpeg", "jpg").replace(/\+.*/, "")}` : "pasted file"),
          mimeType: file.type || "",
          size: file.size,
          data: null,
          url: URL.createObjectURL(file),
        };
        this.attachments.push(entry);
        const reader = new FileReader();
        reader.onload = () => {
          entry.data = String(reader.result).split(",")[1] || "";
        };
        reader.readAsDataURL(file);
      }
      this.renderContext();
    }

    /** Whether the Plan chip is on (#721): this composer's choice for the thread ("" for a new one), else the thread's planNext. */
    planOn() {
      const t = this.thread();
      const key = t?.id || "";
      if (this.planChips?.has(key)) return this.planChips.get(key);
      return Boolean(t ? t.planNext : this.settings().planNext);
    }

    setPlan(on) {
      this.planChips ??= new Map();
      this.planChips.set(this.thread()?.id || "", on);
      this.renderContext();
    }

    /** Drop the composer's files, freeing their preview URLs. */
    clearAttachments() {
      for (const file of this.attachments) if (file.url) URL.revokeObjectURL(file.url);
      this.attachments = [];
    }

    renderComposerBar() {
      const s = this.settings();
      const t = this.thread();
      const bar = document.createDocumentFragment();
      this.renderForkNote(t);
      this.renderContext();
      const info = modelInfo(s.provider, s.model);
      const model = button("", "ag-pill", (event) => this.modelMenu(event.currentTarget), "Model", false);
      model.dataset.wheel = "model";
      model.append(providerIcon(s.provider), el("span", null, info?.label || s.model));
      bar.append(model);
      const hasEffort = info?.efforts?.length || info?.params?.some((p) => p.id !== CONTEXT_PARAM);
      if (hasEffort) {
        const effortLabel = s.effort ? info.efforts.find((e) => e.id === s.effort)?.label || s.effort : info.defaultEffort ? `${info.efforts.find((e) => e.id === info.defaultEffort)?.label || info.defaultEffort}` : "Default";
        const fast = info.params?.find((p) => p.id === "fast");
        const fastOn = fast ? (s.modelParams?.fast ?? fast.default) === "true" : false;
        const eff = button("", "ag-pill", (event) => this.effortMenu(event.currentTarget), "Reasoning and model options", false);
        eff.dataset.wheel = "effort";
        eff.append(icon("think"), el("span", null, info.efforts.length ? effortLabel : "Options"));
        if (fastOn) eff.append(el("span", "ag-tag tiny", "fast"));
        bar.append(eff);
      }
      {
        // One access picker (#719): the rung and the user's own modes.
        const ap = APPROVALS.find((a) => a.id === s.approval) || APPROVALS[2];
        const detail = s.custom ? `${s.custom.name}: ${ap.label}. ${customDetail(s.custom, s.custom.max)}` : approvalDetail(ap, s.provider);
        const apBtn = button("", `ag-pill ap-${ap.id}`, (event) => this.accessMenu(event.currentTarget), detail);
        apBtn.dataset.wheel = "mode";
        apBtn.append(icon("shield"), el("span", null, s.custom ? `${s.custom.name} · ${ap.label}` : ap.label));
        bar.append(apBtn);
      }
      // Effective permissions show only when they differ from what was asked (#1108): the
      // sandbox name on every Codex chat took composer space and wrapped the bar.
      const perms = t?.effectivePermissions;
      if (perms?.provider === s.provider && (perms.sandbox !== perms.requestedSandbox || perms.approval !== perms.requestedApproval)) {
        const p = perms;
        const detail = `Filesystem: ${p.sandbox} (requested ${p.requestedSandbox}). Approvals: ${p.approval} (requested ${p.requestedApproval}). Reviewer: ${p.reviewer}. Board actions: ${p.boardActions}. Report pages: ${p.reports}. Tool availability is separate from filesystem access; provider approval still applies to page mutations.`;
        const policy = button(`! ${p.sandbox}`, "ag-pill", (event) => placeHoverTip(event.currentTarget, noteTip(detail), 280));
        policy.setAttribute("aria-label", `Effective permissions: ${p.sandbox}`);
        policy.setAttribute("aria-description", detail);
        policy.dataset.permissions = detail;
        bindHoverTip(policy, () => noteTip(detail));
        bar.append(policy);
      }
      const wt = openWorktree(t);
      if (wt) {
        const wtBtn = button("", `ag-pill ag-wt ag-wt-icon${wt.ahead || wt.dirty ? " pending" : ""}`, (event) => this.worktreeMenu(event.currentTarget));
        wtBtn.append(icon("git"));
        wtBtn.setAttribute("aria-label", `Worktree ${wt.branch}`);
        bindHoverTip(wtBtn, () => worktreeTip(openWorktree(this.thread()) || wt));
        bar.append(wtBtn);
      } else if (s.mode === "code" && s.cwd && !t?.stats.turns) {
        const wtBtn = button("", `ag-pill ag-wt-icon toggle${s.useWorktree ? " on" : ""}`, () => this.setWorktree(!this.settings().useWorktree));
        wtBtn.append(icon("git"));
        wtBtn.setAttribute("aria-label", s.useWorktree ? "Worktree on first message. Click to turn off." : "Works in the folder. Click to use a worktree.");
        bindHoverTip(wtBtn, () => worktreePendingTip(this.settings().useWorktree));
        bar.append(wtBtn);
      }
      {
        const wm = WEB_MODES.find((w) => w.id === webMode(s.web)) || WEB_MODES[0];
        const unenforced = wm.id !== "on" && !webEnforced(s.provider);
        const detail = unenforced ? WEB_UNENFORCED : wm.id === "limited" && s.provider === "codex" ? CODEX_LIMITED : wm.id === "limited" && s.provider !== "claude" ? scribeLimited() : wm.detail;
        const web = button(
          "",
          `ag-pill toggle web-${wm.id}${wm.id !== "off" ? " on" : ""}${unenforced ? " web-unenforced" : ""}`,
          (event) => this.webMenu(event.currentTarget),
          detail
        );
        web.append(icon(wm.id === "limited" ? "fetchLimited" : "fetch"));
        // The floating chat is narrow: the icon alone, with the mode in its tooltip and style.
        if (this.variant !== "dock") web.append(el("span", null, wm.label));
        else web.classList.add("ag-web-icon");
        web.setAttribute("aria-label", `${wm.label}: ${detail}`);
        bar.append(web);
      }
      if ((S.scribeSkills || []).some((skill) => !skill.builtin) || s.skills?.length) {
        const effective = effectiveScribeSkills(s);
        const detail = effective.map((skill) => skill.name).join(", ") || "No active skills";
        const skills = button("", "ag-pill ag-skills", (event) => this.skillsMenu(event.currentTarget));
        skills.append(icon("sparkle"), el("span", null, this.variant === "dock" ? String(effective.length) : `${effective.length} ${effective.length === 1 ? "skill" : "skills"}`));
        skills.setAttribute("aria-label", `Skills: ${effective.length}`);
        skills.setAttribute("aria-description", detail);
        bindHoverTip(skills, () => noteTip(detail));
        bar.append(skills);
      }
      const meter = usageChip(planProvider(s.provider, s.model), this.variant !== "full", s.model, this.thread());
      const mic = button("", "ag-pill ag-mic", () => this.audioComposer.toggle(), "Dictate (Ctrl+Shift+Space)", false);
      mic.append(icon("mic"), el("span", "ag-mic-status"));
      mic.setAttribute("aria-label", "Dictate (Ctrl+Shift+Space)");
      // Shown only while dictating (#844), the click twin of Esc.
      const micCancel = button(icon("close"), "ag-pill ag-mic-cancel", () => { this.audioComposer.cancel(); this.focus(); }, "Cancel dictation (Esc)");
      micCancel.hidden = true;
      bar.append(mic, micCancel);
      if (meter) bar.append(meter);
      this.ctxMeter = contextMeter(this);
      bar.append(this.ctxMeter);
      const tail = document.createDocumentFragment();
      if (this.status) {
        // Status dot and run time at the start of the strip, as in the floating chat.
        const status = t?.status || "idle";
        const start = status !== "idle" ? [...(S.details.get(t.id)?.turns.values() || [])].find((x) => x.status === "running")?.startedAt : null;
        this.status.className = `dock-status s-${status}`;
        const sig = `${status}:${start || ""}`;
        if (this.status._sig !== sig) {
          this.status._sig = sig;
          this.status.replaceChildren(el("span", "dock-dot"));
          if (start) this.status.append(setClock(el("span", "ag-clock"), start));
        }
      }
      if (t?.queued) tail.append(el("span", "ag-tag", `${t.queued} queued`));
      if (t?.background) tail.append(el("span", "ag-tag", `${t.background} in background`));
      const running = t && t.status !== "idle";
      if (running) {
        tail.append(button(icon("stop"), "ag-send stop", () => this.stop(), "Stop (Esc twice)", false));
      }
      const how = runningSend();
      const other = how === "steer" ? "queue" : "steer";
      const sendBtn = button(icon("send"), "ag-send", () => this.send(), running ? `${how === "steer" ? "Steer in" : "Queue message"} (Alt+Enter ${other === "steer" ? "steers" : "queues"})` : sendKey() === "mod" ? "Send (Ctrl+Enter)" : "Send (Enter)");
      // While a turn runs, right-click picks queue or steer for this message.
      sendBtn.addEventListener("contextmenu", (event) => {
        const now = this.thread();
        if (!now || now.status === "idle") return;
        event.preventDefault();
        openMenu(sendBtn, [
          ...RUNNING_SEND.map((m) => ({ label: m.label, detail: m.id === how ? "Enter" : "Alt+Enter", run: () => this.send(m.id) })),
          { label: "Send now", detail: "Stops the turn", run: () => this.send("now") },
        ], { width: 180 });
      });
      tail.append(sendBtn);
      window.scribeSyncChildren(this.bar, [bar]);
      this.audioComposer.paint();
      this.ctxMeter = this.bar.lastChild;
      window.scribeSyncChildren(this.sendSlot, [tail]);
    }

    /**
     * Above the input of a fork that has not run yet: how the earlier conversation comes along, and an
     * offer to archive the thread it came from. Both go once the first message is sent.
     */
    /** The protected values and detected secrets in a message and its text files, or null when there are none (or the check fails: the daemon still sends tokens). */
    async protectedHits(text) {
      const files = this.attachments
        .filter((f) => !f.mimeType.startsWith("image/") && typeof f.data === "string" && f.data.length <= 140000)
        .map(({ name, mimeType, data }) => ({ name, mimeType, data }));
      try {
        const res = await fetch("/api/vault/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, files }) });
        if (!res.ok) return null;
        const hits = await res.json();
        return hits.fragments?.length || hits.detected?.length ? hits : null;
      } catch {
        return null;
      }
    }

    showProtect(hits, text, how) {
      this.protectPending = { text, files: this.attachments.length };
      const note = this.protectNote;
      const hints = [...new Set([...hits.fragments, ...hits.detected].map((h) => h.hint))];
      const line = el("div", "ag-fork-line");
      const choose = (answer) => {
        this.protectAnswer = answer;
        void this.send(how);
      };
      // Detected secrets aren't in the vault yet: protecting adds them, then sends the tokens.
      const first = hits.detected.length ? button("Protect & send", "ag-fork-act primary", () => choose("tokens")) : button("Send as ⟦p:…⟧", "ag-fork-act primary", () => choose("tokens"));
      line.append(icon("shield"), el("span", "ag-protect-hints", hints.join(", ")), first, button("Send as is", "ag-fork-act", () => choose("as-is")));
      note.replaceChildren(line);
      note.hidden = false;
    }

    hideProtect() {
      this.protectPending = null;
      if (!this.protectNote || this.protectNote.hidden) return;
      this.protectNote.hidden = true;
      this.protectNote.replaceChildren();
    }

    renderForkNote(t) {
      const note = this.forkNote;
      note.replaceChildren();
      if (t && this.pendingFork) {
        note.hidden = false;
        const pending = this.pendingFork;
        const line = el("div", "ag-fork-line");
        line.append(icon("git"), el("span", null, `Sending will fork this conversation into a new ${PROVIDER_LABEL[pending.settings.provider]} thread.`));
        const actions = el("div", "ag-fork-line");
        actions.append(button("New thread", "ag-fork-act", () => {
            const content = this.composerContent();
            const settings = { ...this.settings(), customMode: pending.settings.customMode !== undefined ? pending.settings.customMode : t.custom?.id ?? null };
            this.emptyComposer();
            this.startDraft(t.scope, settings);
            if (content) this.fillComposer(content);
          }));
        note.append(line, actions);
        if (!t.archived) {
          const archive = button(pending.archive ? "Archive on send ✓" : "Archive on send", "ag-fork-act", () => {
            pending.archive = !pending.archive;
            this.renderForkNote(t);
          });
          archive.setAttribute("aria-pressed", String(pending.archive));
          actions.append(archive);
        }
        return;
      }
      const fork = t && !t.stats.turns ? t.fork : null;
      note.hidden = !fork;
      if (!fork) return;
      const from = S.threads.get(fork.from);
      const fromName = `“${from?.title || fork.title}”`;
      if (t.carry?.how === "summary") {
        const switched = t.provider !== fork.provider;
        const how = t.carry.summarizer
          ? `its first and last messages, and a summary of the rest written by ${t.carry.summarizer}`
          : "its messages and the last reply";
        const line = el("div", "ag-fork-line warn");
        line.append(icon("git"), el("span", null, `${switched ? `${PROVIDER_LABEL[t.provider]} can't continue a ${PROVIDER_LABEL[fork.provider]} session` : "This starts a new session"}, so ${fromName} comes along as ${how}.`));
        note.append(line);
      } else {
        const line = el("div", "ag-fork-line");
        line.append(icon("git"), el("span", null, `Continues ${fromName} with its whole conversation, in a session of its own.`));
        note.append(line);
      }
      if (from && !from.archived && !S.forkArchiveSeen.has(t.id)) {
        const line = el("div", "ag-fork-line");
        line.append(
          el("span", null, `Archive ${fromName}?`),
          button(this.archiveOnSend === from.id ? "Archive on send ✓" : "Archive on send", "ag-fork-act", () => {
            this.archiveOnSend = this.archiveOnSend === from.id ? null : from.id;
            this.renderForkNote(this.thread());
          }),
          button(icon("close"), "ag-icon-btn small", () => {
            S.forkArchiveSeen.add(t.id);
            this.archiveOnSend = null;
            this.renderForkNote(this.thread());
          }, "Dismiss")
        );
        note.append(line);
      }
    }

    modelMenu(anchor) {
      const s = this.settings();
      openModelMenu(anchor, s, (provider, model) => this.updateSettings(provider === s.provider ? { model } : { provider, model }));
    }

    effortMenu(anchor) {
      const s = this.settings();
      const info = modelInfo(s.provider, s.model);
      if (!info) return;
      const items = [];
      if (info.efforts.length) {
        items.push({ header: "Reasoning" });
        items.push({ label: "Default", detail: info.defaultEffort ? `Model default (${info.defaultEffort})` : "Model default", checked: !s.effort, run: () => this.updateSettings({ effort: null }) });
        for (const e of info.efforts) items.push({ label: e.label, checked: s.effort === e.id, run: () => this.updateSettings({ effort: e.id }) });
      }
      for (const param of info.params || []) {
        if (param.id === CONTEXT_PARAM) continue;
        items.push({ header: param.label });
        const cur = s.modelParams?.[param.id] ?? param.default;
        for (const o of param.options) {
          items.push({ label: o.label, detail: param.id === "fast" && o.id === "true" ? param.description : undefined, checked: cur === o.id, run: () => this.updateSettings({ modelParams: { ...(s.modelParams || {}), [param.id]: o.id } }) });
        }
      }
      openMenu(anchor, items, { width: 240 });
    }

    /** The access ladder (#719): rungs up to the custom mode's highest, and the user's own modes. */
    accessMenu(anchor) {
      const s = this.settings();
      const max = s.custom?.max || "full";
      // With scope None there are no pages to change, so Board reads like Read-only.
      const noPages = s.scope?.kind === "workspace";
      const items = APPROVALS.map((a) => ({
        label: a.label,
        detail: a.id === "board" && noPages ? "Same as Read-only: this thread has no page access" : approvalDetail(a, s.provider),
        checked: s.approval === a.id,
        danger: a.id === "full",
        disabled: rungRank(a.id) > rungRank(max),
        run: () => this.updateSettings({ approval: a.id, mode: accessMode(a.id) }),
      }));
      const custom = customModes();
      if (custom.length || s.custom) items.push({ separator: true });
      for (const m of custom) {
        items.push({
          label: m.name,
          detail: m.description || customDetail(m, m.base),
          checked: s.custom?.id === m.id,
          // The mode's own rung and web are where a thread starts; they can be changed on the thread after.
          run: () => this.updateSettings({ customMode: m.id, ...(m.approval ? { approval: m.approval } : {}), ...(m.web ? { web: m.web } : {}) }),
        });
      }
      // A deleted mode: the thread keeps what it took away until it leaves it.
      if (s.custom && !custom.some((m) => m.id === s.custom.id)) items.push({ label: s.custom.name, detail: `Deleted. ${customDetail(s.custom, s.custom.max)}`, checked: true, disabled: true });
      if (s.custom) items.push({ label: "No custom mode", detail: "Keep the rung, without the mode's limits", run: () => this.updateSettings({ customMode: null }) });
      items.push({ separator: true }, { label: "Edit modes…", icon: "gear", run: () => window.scribeHarness?.open("modes") });
      openMenu(anchor, items, { width: 300 });
    }

    async skillsMenu(anchor) {
      const threadId = this.threadId;
      await loadScribeSkills(true);
      if (this.threadId !== threadId) return;
      const s = this.settings();
      const effective = new Set(effectiveScribeSkills(s).map((skill) => skill.id));
      const picks = s.skills || [];
      const drop = (id) => this.updateSettings({ skills: (this.settings().skills || []).filter((pick) => pick !== id) });
      const items = (S.scribeSkills || []).map((skill) => {
        const excluded = s.noTools || (skill.builtin && s.scope?.kind === "workspace");
        return {
          label: skill.name,
          detail: skill.missing ? "Unavailable skill" : excluded ? (s.noTools ? "Tools are off for this chat" : "No page access") : skill.enabled ? "On for every chat" : skill.description,
          checked: effective.has(skill.id),
          disabled: Boolean(skill.enabled || skill.missing || excluded),
          run: () => this.updateSettings({ skills: effective.has(skill.id) ? picks.filter((id) => id !== skill.id) : [...picks, skill.id] }),
        };
      });
      for (const id of picks) {
        const skill = (S.scribeSkills || []).find((skill) => skill.id === id);
        if (skill && !skill.missing) continue;
        if (!skill) items.push({ label: "Unavailable skill", detail: id, disabled: true });
        items.push({ label: `Remove ${skill?.name || "unavailable skill"}`, detail: id, run: () => drop(id) });
      }
      items.push({ separator: true }, { label: "Manage skills…", icon: "gear", run: () => window.scribeHarness?.open("skills") });
      openMenu(anchor, items, { width: 300 });
    }

    webMenu(anchor) {
      const s = this.settings();
      const cur = webMode(s.web);
      const items = WEB_MODES.map((w) => ({
        label: w.label,
        detail: w.id !== "on" && !webEnforced(s.provider) ? WEB_UNENFORCED : w.id === "limited" && s.provider === "codex" ? CODEX_LIMITED : w.id === "limited" && s.provider !== "claude" ? scribeLimited() : w.detail,
        checked: cur === w.id,
        run: () => this.updateSettings({ web: w.id }),
      }));
      items.push({ separator: true }, { label: "Edit web allowlist…", icon: "shield", run: () => allowlists.open() });
      openMenu(anchor, items, { width: 300 });
    }

    onKey(event) {
      if (!this.slash.hidden) {
        const items = [...this.slash.querySelectorAll(".ag-slash-item")];
        const at = items.findIndex((i) => i.classList.contains("on"));
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!items.length) return;
          const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
          items.forEach((i, n) => i.classList.toggle("on", n === next));
          items[next]?.scrollIntoView({ block: "nearest" });
          return;
        }
        if ((event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) || event.key === "Tab") {
          if (this.mentionLoading) {
            event.preventDefault();
            return;
          }
          if (items.length) {
            event.preventDefault();
            (items[at >= 0 ? at : 0]).click();
            return;
          }
          if (this.mentionLoading || event.key === "Tab") {
            event.preventDefault();
            return;
          }
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          // Stay closed for this @ until Ctrl+Space, or until it is deleted and typed again.
          if (this.mentionOpen) this.mentionDismissed = { start: this.mentionOpen.start };
          this.hidePicker();
          return;
        }
      }
      if (event.key === " " && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        this.mentionDismissed = null;
        this.mentionDead = null;
        void this.updatePicker();
        return;
      }
      if (this.inlineKey(event)) return;
      // Alt+Enter sends the other way from Chat settings while a turn runs: queue it, or steer it in.
      if (event.key === "Enter" && event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.isComposing) {
        event.preventDefault();
        this.send(runningSend() === "steer" ? "queue" : "steer");
        return;
      }
      // Shift+Enter always inserts a line. Ctrl+Enter always sends. Plain Enter follows Chat settings.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        const mod = event.ctrlKey || event.metaKey;
        if (mod || sendKey() === "enter") {
          event.preventDefault();
          if (!this.input.value.trim() && !this.attachments.length && !this.mentions.length) {
            // The message just sent is neither in the box nor queued yet: act on it once it is.
            if (this.sending) { this.pendingPushes = (this.pendingPushes || 0) + 1; return; }
            if (this.pushQueued()) return;
          }
          this.send();
        }
        return;
      }
      if (event.key === "ArrowUp" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !this.input.value && !this.attachments.length && !this.mentions.length && this.withdrawQueued()) {
        event.preventDefault();
        return;
      }
      if (event.key === "Escape") {
        const t = this.thread();
        if (t && t.status !== "idle") {
          const now = Date.now();
          if (this.lastEsc && now - this.lastEsc < 800) {
            event.preventDefault();
            event.stopPropagation();
            this.stop();
            this.lastEsc = 0;
            return;
          }
          this.lastEsc = now;
        }
      }
    }

    async updatePicker() {
      const value = this.input.value;
      const cur = this.input.selectionStart ?? value.length;
      const slash = this.input.selectionEnd === cur ? slashAt(value, cur) : null;
      if (slash) {
        this.hidePicker();
        await this.showSlash(slash.query);
        return;
      }
      const mention = this.input.selectionEnd === cur ? this.mentionAtCaret(value, cur) : null;
      const dismissed = this.mentionDismissed;
      if (dismissed && value[dismissed.start] !== "@" && value[dismissed.start] !== "#") this.mentionDismissed = null;
      const dead = this.mentionDead;
      const quiet =
        mention &&
        ((this.mentionDismissed && mention.start === this.mentionDismissed.start) ||
          // A query that found nothing finds nothing longer either: stop searching as it grows.
          (dead && dead.start === mention.start && dead.thread === Boolean(mention.thread) && mention.query.startsWith(dead.query)));
      if (mention && !quiet) {
        this.showMentions(mention);
        return;
      }
      if (!this.slash.hidden || this.mentionLoading) this.hidePicker();
    }

    /** The @ or # query at the caret, not counting the text of mentions already placed before it. */
    mentionAtCaret(value, cur) {
      const inline = this.inlineMentions();
      if (inline.some((c) => cur > c.start && cur < c.end)) return null;
      const floor = Math.max(0, ...inline.filter((c) => c.end <= cur).map((c) => c.end));
      const thread = mentionAt(value, cur, "#", floor);
      const page = mentionAt(value, cur, "@", floor);
      // With spaces allowed both can match ("#a @b"): the later one is being typed.
      if (thread && (!page || thread.start > page.start)) return { ...thread, thread: true };
      return page;
    }

    async showSlash(typed) {
      const gen = this.mentionGen;
      const s = this.settings();
      await loadScribeSkills();
      let list = S.commands.get(s.provider);
      if (this.threadId || !list) {
        try {
          const data = await api("GET", this.threadId ? `/threads/${encodeURIComponent(this.threadId)}/commands` : `/commands?provider=${s.provider}`);
          if (data.commands?.length) {
            list = data.commands;
            S.commands.set(s.provider, list);
          }
        } catch {
          /* keep cache */
        }
      }
      if (gen !== this.mentionGen) return;
      const token = slashAt(this.input.value, this.input.selectionStart ?? this.input.value.length);
      if (!token || token.query !== typed || this.input.selectionEnd !== this.input.selectionStart) return;
      const q = typed.toLowerCase();
      const local = LOCAL_SLASH.filter((c) => c.name.includes(q)).map((c) => ({ ...c, local: true }));
      // The open page's template actions (#152): /<id>, with any text after it as {{input}}.
      const page = pageActions(activeTab(), "slash")
        .filter((a) => !LOCAL_SLASH.some((c) => c.name === a.id) && (a.id.includes(q) || a.label.toLowerCase().includes(q)))
        .map((a) => ({ name: a.id, description: a.description ? `${a.label}: ${a.description}` : a.label }));
      const names = new Set([...LOCAL_SLASH.map((c) => c.name.toLowerCase()), ...page.map((c) => c.name.toLowerCase())]);
      const skills = (s.noTools ? [] : S.scribeSkills || []).filter((skill) => {
        const name = skill.name.toLowerCase();
        if (skill.missing || (skill.builtin && s.scope?.kind === "workspace") || !name.includes(q) || names.has(name)) return false;
        names.add(name);
        return true;
      }).map((skill) => ({ name: skill.name, description: `Scribe skill${skill.description ? ` · ${skill.description}` : ""}`, skill }));
      const remote = (list || []).filter((c) => c.name.toLowerCase().includes(q) && !names.has(c.name.toLowerCase()));
      const hits = [...local, ...page, ...skills, ...remote].slice(0, 40);
      this.slash.replaceChildren();
      if (!hits.length) {
        this.slash.hidden = true;
        return;
      }
      hits.forEach((c, i) => {
        const row = button("", `ag-slash-item${i === 0 ? " on" : ""}`, async () => {
          const value = this.input.value;
          const current = slashAt(value, this.input.selectionStart ?? value.length);
          if (!current || current.start !== token.start || current.end !== token.end || current.query !== typed) return;
          const remaining = value.slice(0, current.start) + value.slice(current.end);
          if (c.skill) {
            const instruction = `Use the Scribe skill "${c.name}": read it with skill_read and follow it. `;
            this.input.value = value.slice(0, current.start) + instruction + value.slice(current.end);
            const caret = current.start + instruction.length;
            this.input.setSelectionRange(caret, caret);
            this.syncInline();
            this.hidePicker();
            this.autosize();
            this.syncComposerDraft();
            this.focus();
            if (!effectiveScribeSkills(this.settings()).some((skill) => skill.id === c.skill.id)) {
              const picks = this.settings().skills || [];
              if (!picks.includes(c.skill.id)) await this.updateSettings({ skills: [...picks, c.skill.id] });
            }
            return;
          }
          if (c.local) {
            this.input.value = remaining;
            this.input.setSelectionRange(current.start, current.start);
            this.hidePicker();
            this.autosize();
            if (c.name === "clear") {
              // Move the unsent content to the new thread instead of parking it on the old one.
              const content = this.composerContent();
              this.emptyComposer();
              await this.applyLocalSlash(c.name);
              if (content) this.fillComposer(content);
              this.input.setSelectionRange(current.start, current.start);
            } else {
              void this.applyLocalSlash(c.name);
            }
            this.focus();
            return;
          }
          // Provider and page commands are interpreted at the start when the message is sent.
          this.input.value = `/${c.name} ${remaining.trim()}`;
          this.input.setSelectionRange(this.input.value.length, this.input.value.length);
          this.hidePicker();
          this.autosize();
          this.focus();
        });
        row.append(el("span", "ag-slash-name", `/${c.name}`), el("span", "ag-slash-desc", c.description || c.hint || ""));
        this.slash.append(row);
      });
      this.slash.hidden = false;
    }

    showMentions(mention) {
      const gen = ++this.mentionGen;
      this.mentionLoading = true;
      if (!this.slash.hidden && this.slash.hasAttribute("aria-busy")) {
        this.slash.classList.add("loading");
        this.slash.setAttribute("aria-busy", "true");
      }
      clearTimeout(this.mentionTimer);
      // Threads are matched locally, so they need no debounce.
      if (mention.thread) {
        void this.loadMentions(mention, gen);
        return;
      }
      this.mentionTimer = setTimeout(() => {
        void this.loadMentions(mention, gen);
      }, mention.query ? 70 : 0);
    }

    async loadMentions(mention, gen) {
      if (gen !== this.mentionGen) return;
      const q = mention.query.trim();
      const taken = this.knownMentionKeys();
      if (mention.thread) {
        // Match names only, from the thread list S.threads already keeps live: fetching /threads
        // builds every thread's full view on the daemon (about half a second with a thousand threads).
        const words = q.toLowerCase().split(/\s+/).filter(Boolean);
        const threads = [...S.threads.values()]
          .filter((t) => t.id !== this.threadId && !t.temporary && !taken.has(`thread:${t.id}`) && words.every((w) => `${t.title} ${t.id}`.toLowerCase().includes(w)))
          .sort((a, b) => b.activityAt - a.activityAt)
          .slice(0, 20)
          .map((t) => ({ kind: "thread", id: t.id, title: t.title }));
        this.mentionLoading = false;
        this.renderMentionPicker({ threads, mention, loading: false });
        return;
      }
      const s = this.settings();
      const folders = this.localFolderMentions(q, taken);
      const wantFiles = s.mode === "code" && s.cwd;
      // Keep the previous results (and scroll position) until the latest search completes.
      if (this.slash.hidden || !this.slash.hasAttribute("aria-busy")) {
        this.renderMentionPicker({ pages: [], folders, files: [], mention, loading: true });
      }
      try {
        const [pages, folderHits, files] = await Promise.all([
          this.searchPageMentions(q, taken),
          folders.length ? Promise.resolve(folders) : this.fetchFolderMentions(q, taken),
          wantFiles ? this.searchFileMentions(s.cwd, q, taken) : Promise.resolve([]),
        ]);
        if (gen !== this.mentionGen) return;
        this.mentionLoading = false;
        this.renderMentionPicker({ pages, folders: folderHits, files, mention, loading: false });
      } catch {
        if (gen !== this.mentionGen) return;
        this.mentionLoading = false;
        this.renderMentionPicker({ pages: [], folders, files: [], mention, loading: false });
      }
    }

    localFolderMentions(query, taken) {
      const q = query.toLowerCase();
      return (app()?.folders?.() || [])
        .map((f) => ({ kind: "folder", id: f.id, path: folderPath(f.id) || f.name }))
        .filter((f) => f.path && !taken.has(`folder:${f.id}`) && (!q.trim() || mentionScore(f.path, q) > 0))
        .sort((a, b) => mentionScore(b.path, q) - mentionScore(a.path, q))
        .slice(0, 8);
    }

    async fetchFolderMentions(query, taken) {
      try {
        const res = await fetch("/api/folders/tree");
        if (!res.ok) return [];
        const data = await res.json();
        const q = query.toLowerCase();
        return (data.folders || [])
          .filter((f) => f.path && !taken.has(`folder:${f.id}`) && (!q.trim() || mentionScore(f.path, q) > 0))
          .sort((a, b) => mentionScore(b.path, q) - mentionScore(a.path, q))
          .slice(0, 8)
          .map((f) => ({ kind: "folder", id: f.id, path: f.path }));
      } catch {
        return [];
      }
    }

    async searchPageMentions(query, taken) {
      try {
        const url = `/api/search?limit=16${query ? `&query=${encodeURIComponent(query)}` : ""}`;
        const res = await fetch(url);
        if (!res.ok) return [];
        const data = await res.json();
        return (data.tabs || [])
          .filter((t) => t.id && t.key && !taken.has(`page:${t.id}`))
          .slice(0, 12)
          .map((t) => ({ kind: "page", id: t.id, key: t.key, title: t.title, folder: t.folder || "" }));
      } catch {
        return [];
      }
    }

    async searchFileMentions(cwd, query, taken) {
      try {
        const data = await api("GET", `/fs/files?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}&limit=16`);
        return (data.files || [])
          .filter((f) => f.path && !taken.has(`file:${f.path}`))
          .slice(0, 12)
          .map((f) => ({ kind: "file", path: f.path, name: f.name || R.basename(f.path) }));
      } catch {
        return [];
      }
    }

    /** The current page (also @this) and its folder, when the query still fits them. */
    hereMentions(query, taken) {
      const tab = activeTab();
      if (!tab) return [];
      const q = query.toLowerCase();
      const items = [];
      if (!taken.has(`page:${tab.id}`) && (!q.trim() || "this".startsWith(q) || mentionScore(tab.title, q) > 0)) {
        items.push({ kind: "page", id: tab.id, key: tab.key, title: tab.title, folder: "@this" });
      }
      const path = tab.folderId ? folderPath(tab.folderId) : "";
      if (path && !taken.has(`folder:${tab.folderId}`) && (!q.trim() || mentionScore(path, q) > 0)) {
        items.push({ kind: "folder", id: tab.folderId, path });
      }
      return items;
    }

    renderMentionPicker({ pages = [], folders = [], files = [], threads = [], mention, loading }) {
      this.slash.classList.toggle("loading", loading);
      this.slash.setAttribute("aria-busy", String(loading));
      this.slash.replaceChildren();
      const here = mention.thread ? [] : this.hereMentions(mention.query, this.knownMentionKeys());
      const hereKeys = new Set(here.map(chipKey));
      // Pages and folders in one list, best match first; the icon tells them apart.
      const q = mention.query;
      const ranked = [
        ...pages.filter((p) => !hereKeys.has(chipKey(p))).map((item, rank) => ({ item, rank, score: mentionScore(item.title, q) })),
        ...folders.filter((f) => !hereKeys.has(chipKey(f))).map((item, rank) => ({ item, rank, score: Math.max(mentionScore(item.path, q), mentionScore(String(item.path).split("/").pop(), q)) })),
      ];
      // The search ranks pages by more than their titles: a page it found keeps its place among equals.
      ranked.sort((x, y) => y.score - x.score || x.rank - y.rank);
      const sections = [
        { title: "Here", items: here },
        { title: "Threads", items: threads },
        { title: "Library", items: ranked.map((r) => r.item) },
        { title: "Files", items: files },
      ];
      let first = true;
      for (const section of sections) {
        if (!section.items.length) continue;
        this.slash.append(el("div", "ag-slash-head", section.title));
        for (const item of section.items) {
          const on = first;
          first = false;
          const row = button("", `ag-slash-item${on ? " on" : ""}`, () => this.pickMention(item, mention));
          row.addEventListener("mousedown", (event) => event.preventDefault());
          const name = item.kind === "thread" ? item.title || "Thread" : item.kind === "page" ? item.title : item.kind === "folder" ? item.path : item.name || R.basename(item.path);
          const detail = item.kind === "thread" ? item.id : item.kind === "page" ? item.folder : item.kind === "file" ? R.dirname(item.path) : "";
          row.append(icon(chipIcon(item)), el("span", "ag-slash-title", name));
          if (detail) row.append(el("span", "ag-slash-desc", detail));
          row.dataset.tooltip = item.kind === "thread" ? `Give this chat read access to ${item.title || item.id}` : item.kind === "file" ? item.path : item.kind === "page" ? item.key : item.path;
          if (item.kind === "thread") row.setAttribute("aria-description", row.dataset.tooltip);
          this.slash.append(row);
        }
      }
      if (!this.slash.querySelector(".ag-slash-item")) {
        if (!loading) {
          // Nothing fits: get out of the way, and don't search again while this query only grows.
          this.mentionDead = { start: mention.start, query: mention.query, thread: Boolean(mention.thread) };
          this.slash.hidden = true;
          this.mentionOpen = null;
          return;
        }
        this.slash.append(el("div", "ag-slash-empty", "Searching…"));
      }
      this.mentionOpen = mention;
      this.slash.hidden = false;
    }

    pickMention(item, mention) {
      if (this.mentionLoading) return;
      const chip =
        item.kind === "thread"
          ? { kind: "thread", id: item.id, title: item.title }
          : item.kind === "page"
          ? { kind: "page", id: item.id, key: item.key, title: item.title }
          : item.kind === "folder"
            ? { kind: "folder", id: item.id, path: item.path }
            : { kind: "file", path: item.path };
      const key = chipKey(chip);
      const done = () => {
        this.hidePicker();
        this.renderContext();
        this.autosize();
        this.focus();
      };
      if (key && this.knownMentionKeys().has(key)) return done();
      // The same item attached as a chip (from the page, an earlier draft) moves into the text.
      const attached = this.mentions.findIndex((c) => !c.inline && key && chipKey(c) === key);
      if (attached < 0 && this.mentions.length >= MENTION_LIMIT) {
        notice(`Up to ${MENTION_LIMIT} mentions per message`);
        return done();
      }
      if (attached >= 0) this.mentions.splice(attached, 1);
      const value = this.input.value;
      const cur = this.input.selectionStart ?? value.length;
      const at = this.mentionAtCaret(value, cur) || mention || { start: cur, end: cur };
      const token = mentionToken(chip);
      const space = /^\s/.test(value.slice(at.end)) ? "" : " ";
      const delta = token.length + space.length - (at.end - at.start);
      for (const c of this.mentions) {
        if (c.inline && c.start >= at.end) {
          c.start += delta;
          c.end += delta;
        }
      }
      this.input.value = `${value.slice(0, at.start)}${token}${space}${value.slice(at.end)}`;
      const caret = at.start + token.length + 1;
      this.input.setSelectionRange(caret, caret);
      this.mentions.push({ ...chip, inline: true, token, start: at.start, end: at.start + token.length });
      this.inputPrev = this.input.value;
      done();
    }

    async stop() {
      const t = this.thread();
      if (!t) return;
      await api("POST", `/threads/${encodeURIComponent(t.id)}/cancel`).catch((err) => notice(err.message));
    }

    /**
     * Enter on an empty composer while a turn runs: steer the first queued message into the turn,
     * or, when one is already steering (or Settings say so), stop the turn and send it now.
     */
    pushQueued() {
      const t = this.thread();
      if (!t || t.status === "idle") return false;
      const target = emptyEnterTarget(t.id) || this.justQueuedTarget(t.id);
      if (!target) return false;
      this.queueAction(target.action, target.id);
      return true;
    }

    /** The message this composer just queued, while its item has not reached the transcript yet. */
    justQueuedTarget(threadId) {
      const sent = this.justQueued;
      if (!sent || sent.threadId !== threadId || Date.now() - sent.at > 5000) return null;
      if (S.details.get(threadId)?.byId.has(sent.id)) return null;
      return { id: sent.id, action: emptyEnter() === "send" ? "send-now" : "steer" };
    }

    /** One at a time, in the order pressed: a second Enter reaches the server after the first's steer. */
    queueAction(action, itemId) {
      const t = this.thread();
      if (!t) return;
      const path = `/threads/${encodeURIComponent(t.id)}/${action}`;
      this.queueChain = (this.queueChain || Promise.resolve()).then(() => api("POST", path, { itemId }).catch((err) => notice(err.message)));
    }

    /** Up on an empty composer: take the latest queued or waiting steered message back into the input. */
    withdrawQueued(itemId) {
      const t = this.thread();
      if (!t || this.withdrawing) return false;
      const steering = (S.details.get(t.id)?.items || []).some((it) => it.kind === "user" && it.steer === "waiting");
      if (!t.queued && !steering) return false;
      this.withdrawing = true;
      this.input.readOnly = true;
      api("POST", `/threads/${encodeURIComponent(t.id)}/withdraw`, { itemId })
        .then((msg) => {
          const attachments = [...(msg.images || []), ...(msg.files || [])].map((f) => ({ ...f, size: Math.floor((f.data.length * 3) / 4), url: base64Url(f.data, f.mimeType) }));
          if (this.threadId !== t.id) {
            const content = { text: msg.text || "", attachments, mentions: msg.context || [] };
            S.composers.set(t.id, content);
            syncThreadDraft(t, content);
            return;
          }
          this.input.value = msg.text || "";
          this.clearAttachments();
          this.attachments = attachments;
          this.restoreContextChips(msg.context);
          this.renderContext();
          this.autosize();
          this.focus();
          this.input.setSelectionRange(this.input.value.length, this.input.value.length);
        })
        .catch((err) => notice(err.message))
        .finally(() => { this.withdrawing = false; this.input.readOnly = false; });
      return true;
    }

    async editQueued(item) {
      const threadId = this.threadId;
      const pending = (S.details.get(threadId)?.items || []).filter((it) => it.kind === "user" && !it.turnId && !it.dropped && it.steer !== "folded");
      if (!item.editing && pending[pending.length - 1]?.id === item.id && !this.composerContent()) {
        this.withdrawQueued(item.id);
        return;
      }
      const path = `/threads/${encodeURIComponent(threadId)}/queued/${encodeURIComponent(item.id)}`;
      let token;
      try { ({ token } = await api("POST", `${path}/edit`, { recover: Boolean(item.editing) })); }
      catch (err) { notice(err.message); return; }
      let finished = false;
      let saving = false;
      const { panel, close } = modal("ag-queued-edit", () => {
        if (!finished) api("POST", `${path}/edit-finish`, { token }).catch((err) => notice(err.message));
      }, () => finished || !saving);
      panel.setAttribute("aria-label", "Edit pending message");
      panel.append(el("h2", "ag-modal-title", "Edit message"));
      const input = el("textarea", "ag-input ag-queued-editor");
      input.value = item.text || "";
      input.setAttribute("aria-label", "Message");
      const actions = el("div", "ag-modal-actions");
      const save = button("Save", "ag-btn small primary", async () => {
        if (saving) return;
        saving = true;
        save.disabled = true;
        try {
          await api("POST", `${path}/edit-finish`, { token, text: input.value });
          finished = true;
          close();
        } catch (err) { notice(err.message); }
        finally { saving = false; save.disabled = false; }
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save.click(); }
      });
      actions.append(el("span", "ag-grow"), button("Cancel", "ag-btn small", close), save);
      panel.append(input, actions);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }

    /** how: "queue", "steer" or "now" (stop the turn for it) for a message sent while a turn runs; Chat settings choose by default. */
    async send(how = runningSend()) {
      if (this.withdrawing || this.sending) return;
      const text = this.input.value.trim();
      const localCmd = /^\/(clear|here|folder|workspace|global|web_full|web_limited|web_off)$/i.exec(text);
      if (localCmd && (localCmd[1].toLowerCase() === "clear" || localCmd[1].toLowerCase().startsWith("web_") || !this.attachments.length)) {
        this.input.value = "";
        this.hidePicker();
        this.autosize();
        await this.applyLocalSlash(localCmd[1].toLowerCase());
        this.syncComposerDraft();
        return;
      }
      // "/plan <task>" sends a plan turn (#721); "/plan" alone turns the Plan chip on.
      const planCmd = /^\/plan(?:\s+|$)/i.exec(text);
      if (planCmd && !text.slice(planCmd[0].length).trim() && !this.attachments.length) {
        this.input.value = "";
        this.hidePicker();
        this.autosize();
        this.setPlan(true);
        this.syncComposerDraft();
        return;
      }
      const actionCmd = planCmd ? null : /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(text);
      const actionTab = actionCmd ? activeTab() : null;
      const action = actionTab ? pageActions(actionTab, "slash").find((a) => a.id === actionCmd[1]) : null;
      if (action) {
        // A selection attached from the page (Ask agent) becomes the action's {{selection}}.
        const selection = this.mentions
          .filter((c) => c.kind === "selection")
          .map((c) => c.text)
          .join("\n\n");
        if (action.selection === "required" && !selection) {
          notice(`${action.label}: select text on the page first`);
          return;
        }
        this.input.value = "";
        this.hidePicker();
        this.autosize();
        if (action.selection !== "none") this.mentions = this.mentions.filter((c) => c.kind !== "selection");
        this.renderContext();
        await runAction(actionTab, action, { selection: action.selection === "none" ? "" : selection, input: actionCmd[2] || "", view: this });
        return;
      }
      if (!text && !this.attachments.length) return;
      if (this.attachments.some((f) => f.data === null)) {
        // Still being read (a large file just dropped): try again in a moment.
        setTimeout(() => this.send(how), 100);
        return;
      }
      // Protected values (#1048): the daemon hands the provider tokens unless the user picks Send as is.
      // Enter again on the same message takes the chip's first choice.
      let protect = this.protectAnswer || (this.protectPending?.text === text && this.protectPending.files === this.attachments.length ? "tokens" : null);
      this.protectAnswer = null;
      if (!protect) {
        this.sending = true;
        const hits = await this.protectedHits(text);
        this.sending = false;
        if (hits && this.input.value.trim() === text) {
          this.showProtect(hits, text, how);
          return;
        }
      }
      this.hideProtect();
      const asIs = protect === "as-is";
      this.sending = true;
      // Reuse a draft whose creation has not returned yet, rather than creating a second thread.
      if (this.draft?.saving) await this.draft.saving;
      if (this.threadId && draftWrites.has(this.threadId)) await draftWrites.get(this.threadId).promise;
      // Check before consuming the draft: a missing workspace needs a repair popup, not a failed turn.
      try {
        const cwd = this.settings().cwd;
        if (cwd) {
          const folder = await api("GET", `/fs?check=1&path=${encodeURIComponent(cwd)}`);
          if (folder.exists === false) {
            await loadMissing();
            const repaired = await locateWorkspace(cwd);
            // New-thread drafts and pending forks are local, so relocation events cannot update them.
            if (repaired && (!this.thread() || this.pendingFork)) {
              await this.setWorkspace(repaired.to.replace(/[\\/]+$/, "") + cwd.slice(repaired.from.replace(/[\\/]+$/, "").length));
            }
            this.sending = false;
            return;
          }
        }
      } catch (err) {
        this.sending = false;
        notice(err.message);
        return;
      }
      const context = this.composerContext(text);
      const sending = this.attachments.map(({ name, mimeType, data }) => ({ name, mimeType, data }));
      const images = sending.filter((f) => f.mimeType.startsWith("image/"));
      const files = sending.filter((f) => !f.mimeType.startsWith("image/"));
      const held = this.attachments;
      const heldMentions = this.mentions;
      this.attachments = [];
      this.mentions = [];
      this.input.value = "";
      this.autosize();
      this.renderContext();
      this.hidePicker();
      const sent = this.thread();
      const planKey = sent?.id || "";
      const plan = Boolean(planCmd) || this.planOn();
      const planChoice = this.planChips?.get(planKey);
      this.planChips?.delete(planKey);
      let archiveAfterSend = this.archiveOnSend;
      if (sent) {
        // Sent, so no longer a draft; the daemon clears its copy when the message arrives.
        sent.draft = null;
        S.composers.delete(sent.id);
      }
      try {
        let id = this.threadId;
        if (id && this.pendingFork) {
          const pending = this.pendingFork;
          const { thread } = await api("POST", `/threads/${encodeURIComponent(id)}/fork`, pending.settings);
          S.threads.set(thread.id, thread);
          S.details.set(thread.id, { items: [], byId: new Map(), turns: new Map() });
          this.threadId = id = thread.id;
          this.pendingFork = null;
          this.archiveOnSend = pending.archive ? sent.id : null;
          archiveAfterSend = this.archiveOnSend;
          if (this.variant !== "dock") setCurrent(id);
          else dock.remember(id);
          // The fork endpoint chooses the provider/model; apply other pending composer settings too.
          await this.updateSettings(pending.settings);
          this.renderAll();
        }
        if (!id) {
          const cur = this.settings();
          const { thread } = await api("POST", "/threads", {
            provider: cur.provider,
            model: cur.model,
            effort: cur.effort,
            modelParams: cur.modelParams,
            mode: cur.mode,
            customMode: cur.custom?.id ?? null,
            approval: cur.approval,
            web: cur.web,
            skills: cur.skills || [],
            cwd: cur.cwd,
            useWorktree: Boolean(cur.useWorktree),
            scope: cur.scope,
          });
          S.threads.set(thread.id, thread);
          S.details.set(thread.id, { items: [], byId: new Map(), turns: new Map() });
          id = thread.id;
          this.threadId = id;
          this.draft = null;
          if (this.variant !== "dock") setCurrent(id);
          else dock.remember(id);
          this.renderAll();
        }
        this.stick = true;
        // dock: the host watches a floating-chat turn for a new page on its way (pageIntent.ts).
        // plan: false too, so a planNext the user turned off is dropped.
        const res = await api("POST", `/threads/${encodeURIComponent(id)}/messages`, { text, images, files, context, plan, ...(how === "steer" ? { steer: true } : how === "now" ? { now: true } : {}), ...(this.variant === "dock" ? { dock: true } : {}), ...(asIs ? { asIs: true } : {}) });
        // Until its item reaches the transcript, Enter on the empty box still finds this message.
        if (res?.queued && res.item?.id) this.justQueued = { threadId: id, id: res.item.id, at: Date.now() };
        this.renderComposerBar();
        if (archiveAfterSend) {
          const from = archiveAfterSend;
          if (this.threadId === id) this.archiveOnSend = null;
          api("PATCH", `/threads/${encodeURIComponent(from)}`, { archived: true }).catch((err) => notice(err.message));
        }
        for (const file of held) if (file.url) URL.revokeObjectURL(file.url);
        this.renderContext();
      } catch (err) {
        notice(err.message);
        if (!this.input.value && !this.attachments.length && !this.mentions.length) {
          this.input.value = text;
          if (planChoice !== undefined) this.planChips.set(planKey, planChoice);
          this.attachments = held;
          this.mentions = heldMentions;
          this.autosize();
          this.renderContext();
        } else {
          for (const file of held) if (file.url) URL.revokeObjectURL(file.url);
        }
      } finally {
        this.sending = false;
        // Enter presses on the emptied box while the message was on its way act on it now.
        const presses = this.pendingPushes || 0;
        this.pendingPushes = 0;
        for (let i = 0; i < presses; i++) this.pushQueued();
      }
    }
  }

  /** Markdown to one plain line for previews: link labels kept, markup dropped. */
  function plain(text) {
    return String(text || "")
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, key, label) => label || key)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`#>~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function lastLine(text) {
    const s = String(text || "").trimEnd();
    const i = s.lastIndexOf("\n");
    return plain(i < 0 ? s : s.slice(i + 1)).slice(0, 160);
  }

  /** One live step as the collapsed dock and pages' step feeds show it: { kind, text }, or null. */
  function liveStep(item) {
    if (item.kind === "tool") {
      const helper = helperCall(item);
      if (helper) return { kind: `k-${item.tool}`, text: helperLine(helper) };
      const text = item.tool === "edit" && item.files?.length ? `Edited ${item.files.map((f) => `${R.basename(f.path)} +${f.added} −${f.removed}`).join(", ")}` : item.detail && item.tool === "execute" ? `$ ${item.detail}` : item.title;
      return { kind: `k-${item.tool}`, text };
    }
    if (item.kind === "notice") return { kind: item.level, text: item.text };
    if (item.kind === "reasoning") return { kind: "reason", text: lastLine(item.text) || "Thinking…" };
    if (item.kind === "text") return { kind: "text", text: lastLine(item.text) };
    if (item.kind === "browser_handoff") return { kind: "question", text: item.message || "Waiting for the browser" };
    return null;
  }

  const PAGE_WRITE_TOOLS = new Set(["page_show", "page_patch", "page_update", "page_action"]);

  /**
   * A page_show call still under way that makes a page there isn't one of yet, in front: { title }.
   * A call with no input yet says nothing about which page it is for, so it has to wait.
   */
  function newPageCall(item) {
    if (item.kind !== "tool" || item.parentToolId || (item.status !== "pending" && item.status !== "running")) return null;
    if (!isRecord(item.input) || item.input.background === true) return null;
    const page = pageTool(item);
    if (page?.name !== "page_show") return null;
    if (page.ref && app()?.resolvePages?.([page.ref])?.[page.ref]) return null;
    return { title: typeof item.input.title === "string" ? item.input.title.trim() : "" };
  }

  /** A finished page_show call that put a page in front of the user. */
  function shownPageCall(item) {
    if (item.kind !== "tool" || item.parentToolId || (item.status !== "done" && item.status !== "error")) return false;
    return pageTool(item)?.name === "page_show" && !(isRecord(item.input) && item.input.background === true);
  }

  function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  /**
   * A call to one of Scribe's page-writing tools, read for the chat: { name, ref, title, verb, summary }.
   * Claude names it mcp__scribe__page_show; Cursor and Pi title it "Scribe: page_show".
   */
  function pageTool(it) {
    if (it.tool !== "mcp") return null;
    const name = /^Scribe:\s+(page_\w+)/.exec(it.title || "")?.[1] || (PAGE_WRITE_TOOLS.has(it.name) ? it.name : "");
    if (!PAGE_WRITE_TOOLS.has(name)) return null;
    const input = isRecord(it.input) ? it.input : {};
    const result = parseToolJson(it.output);
    const ref = [input.key, input.id, result?.key, result?.id].find((v) => typeof v === "string" && v.trim()) || "";
    const resolved = ref ? app()?.resolvePages?.([ref])?.[ref] : null;
    const title = resolved?.title || result?.title || (typeof input.title === "string" && input.title) || ref.replace(/^scribe:/, "") || "page";
    const done = it.status === "done";
    const page = { name, ref, title, verb: "", summary: "" };
    if (name === "page_show") {
      page.verb = done ? (result?.created ? "Created" : "Showed") : it.status === "error" ? "Show" : "Showing";
      if (typeof input.htmlPath === "string") page.summary = "from file";
    } else if (name === "page_patch") {
      page.verb = done ? "Edited" : it.status === "error" ? "Edit" : "Editing";
      const n = Array.isArray(input.edits) ? input.edits.length : 0;
      page.summary = n ? `${n} ${n === 1 ? "edit" : "edits"}` : typeof input.htmlPath === "string" ? "whole page" : typeof input.title === "string" ? "title" : "";
    } else if (name === "page_update") {
      page.verb = done ? "Updated" : it.status === "error" ? "Update" : "Updating";
      const ops = Array.isArray(input.ops) ? input.ops.filter(isRecord) : [];
      page.summary = ops.length === 1 ? opLine(ops[0]) : ops.length ? `${ops.length} changes` : "";
    } else page.summary = actionSummary(typeof input.action === "string" ? input.action : "", isRecord(input.args) ? input.args : {}, result?.result, done);
    return page;
  }

  /**
   * A browser_open call, read for the chat widget: { title, url, key }.
   * Claude names it mcp__scribe__browser_open; Cursor and Pi title it "Scribe: browser_open".
   */
  function browserOpenInfo(it) {
    if (!it || it.kind !== "tool") return null;
    if (!/(?:^|__)browser_open$/.test(it.name || "") && !/(?:^|:\s*)browser_open\b/.test(it.title || "")) return null;
    const input = isRecord(it.input) ? it.input : {};
    const result = parseToolJson(it.output);
    const tab = isRecord(result?.tab) ? result.tab : null;
    const url = [result?.url, tab?.url, input.url].find((v) => typeof v === "string" && v.trim()) || "";
    const key = [result?.key, input.key].find((v) => typeof v === "string" && v.trim()) || "";
    const title =
      [result?.title, tab?.title, input.title].find((v) => typeof v === "string" && v.trim()) ||
      (url ? url.replace(/^https?:\/\//, "").split("/")[0] : "") ||
      key.replace(/^scribe:/, "") ||
      "Page";
    return { title, url, key };
  }

  function latestBrowserOpenId(threadId) {
    const items = S.details.get(threadId)?.items;
    if (!items) return "";
    for (let i = items.length - 1; i >= 0; i--) {
      if (browserOpenInfo(items[i])) return items[i].id;
    }
    return "";
  }

  /** Keep the target and search terms visible without opening a file tool's JSON. */
  function fileToolSummary(it) {
    if (it.tool !== "mcp") return null;
    const name = /^Scribe:\s+(read_file|grep_files|list_files)\b/.exec(it.title || "")?.[1]
      || /^mcp__scribe__(read_file|grep_files|list_files)$/.exec(it.name || "")?.[1];
    if (!name || !isRecord(it.input)) return null;
    const input = it.input;
    const path = typeof input.path === "string" && input.path.trim() ? input.path : ".";
    const parts = [];
    if (name === "read_file") {
      if (typeof input.path !== "string" || !input.path.trim()) return null;
      parts.push(`Read ${path}`);
      if (Number.isInteger(input.offset) || Number.isInteger(input.limit)) {
        const start = Number.isInteger(input.offset) && input.offset > 0 ? input.offset : 1;
        const limit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 1000) : 200;
        const result = parseToolJson(it.output);
        if (result?.kind !== "directory") parts.push(`from line ${start}, up to ${limit} lines`);
      }
    } else if (name === "grep_files") {
      if (typeof input.pattern !== "string") return null;
      parts.push(`Search “${input.pattern}” in ${path}`);
    } else parts.push(`List files in ${path}`);
    if (typeof input.glob === "string" && input.glob) parts.push(input.glob);
    if (name === "grep_files" && input.fixedStrings) parts.push("literal");
    if (name === "grep_files" && input.ignoreCase) parts.push("ignore case");
    if (name !== "read_file" && Number.isInteger(input.offset) && input.offset > 1) parts.push(`from result ${input.offset}`);
    return parts.join(" · ");
  }

  /**
   * A shell step's command as the agent wrote it. Codex reports the shell it ran under around it,
   * quoted for that shell: "C:\\...\\powershell.exe" -Command '…' or /bin/bash -lc '…'.
   */
  function shellCommandText(command) {
    const text = String(command || "");
    const m = /^\s*(?:"(?:[^"]*[\\/])?(powershell|pwsh|bash|zsh|sh)(?:\.exe)?"|(?:[^"\s]*[\\/])?(powershell|pwsh|bash|zsh|sh)(?:\.exe)?)(?:\s+-(?:NoProfile|NoLogo|NonInteractive|l|login)|\s+-ExecutionPolicy\s+\w+)*\s+-(?:Command|c|lc)\s+([\s\S]+?)\s*$/i.exec(text);
    if (!m) return text;
    const ps = /^(powershell|pwsh)$/i.test(m[1] || m[2]);
    const arg = m[3];
    if (arg.length >= 2 && arg[0] === "'" && arg.endsWith("'")) {
      const inner = arg.slice(1, -1);
      if (ps) return inner.replace(/''/g, "'");
      // Any other quote means the argument was several quoted pieces: show it as given.
      return inner.replace(/'\\''/g, "").includes("'") ? arg : inner.replace(/'\\''/g, "'");
    }
    if (arg.length >= 2 && arg[0] === '"' && arg.endsWith('"')) {
      const inner = arg.slice(1, -1);
      return ps ? inner.replace(/(?:`|\\)"/g, '"') : inner.replace(/\\(["\\$`])/g, "$1");
    }
    return arg;
  }

  /** The first non-empty string among an input's fields. */
  function firstText(input, ...keys) {
    for (const k of keys) {
      const v = input[k];
      if (typeof v === "string" && v.trim()) return v.trim().split("\n")[0];
    }
    return "";
  }

  function pageName(input) {
    const ref = firstText(input, "key", "id");
    return (ref && app()?.resolvePages?.([ref])?.[ref]?.title) || ref.replace(/^scribe:/, "");
  }

  /** Scribe's own tools as a verb and what it acts on, for the step head: [verb, target]. */
  const SCRIBE_TOOL_LABELS = {
    thread_update: (i) => (typeof i.title === "string" && i.title.trim() ? ["Rename thread", i.title] : i.workspace ? ["Move workspace", i.workspace] : ["Update thread"]),
    thread_schedule: (i) => (i.cancel ? ["Cancel schedule"] : ["Schedule continuation", typeof i.inMinutes === "number" ? `in ${i.inMinutes} min` : firstText(i, "at")]),
    thread_list: (i) => ["Find threads", firstText(i, "query", "q")],
    thread_read: (i) => ["Read thread", firstText(i, "thread", "id")],
    thread_access: (i) => ["Ask to read thread", firstText(i, "thread", "id")],
    thread_worktree: (i) => [{ merge: "Merge thread's worktree", leave: "Leave thread's worktree", discard: "Discard thread's worktree" }[i?.action] || "Close thread's worktree", firstText(i, "thread")],
    skill_read: (i) => ["Read skill", [firstText(i, "name"), firstText(i, "file")].filter(Boolean).join(" · ")],
    memory_save: (i) => [i.id ? "Update memory" : "Save memory", firstText(i, "title", "text")],
    memory_delete: (i) => ["Delete memory", firstText(i, "id")],
    memory_list: () => ["List memories"],
    ask_user: (i) => ["Ask you", firstText(i, "title") || firstText(Array.isArray(i.questions) && isRecord(i.questions[0]) ? i.questions[0] : {}, "question", "label")],
    web_request: (i) => ["Ask for web access", firstText(i, "reason", "why")],
    page_read: (i) => ["Read page", pageName(i)],
    page_list: () => ["List open pages"],
    page_state: (i) => ["Read page data", pageName(i)],
    page_grep: (i) => ["Search page", [pageName(i), firstText(i, "pattern", "query")].filter(Boolean).join(" · ")],
    page_wait: (i) => ["Wait on page", pageName(i)],
    page_ask: (i) => ["Ask on page", pageName(i)],
    page_open: (i) => ["Open page", pageName(i)],
    page_close: (i) => ["Close page", pageName(i)],
    page_screenshot: (i) => ["Screenshot page", pageName(i)],
    page_access: (i) => ["Ask for page access", pageName(i)],
    page_pin: (i) => ["Pin page", pageName(i)],
    page_unpin: (i) => ["Unpin page", pageName(i)],
    library_search: (i) => ["Search library", firstText(i, "query", "q")],
    library_folders: () => ["List library folders"],
    scribe_docs: (i) => ["Read Scribe docs", firstText(i, "section", "topic")],
    settings_find: (i) => ["Find settings", firstText(i, "query", "q")],
    settings_show: () => ["Show settings"],
    widget_show: (i) => ["Show in chat", firstText(i, "title")],
    component_show: (i) => ["Show in chat", firstText(i, "title")], // before #930
    harness_docs: () => ["Read agent setup docs"],
    harness_change: () => ["Change agent setup"],
    agent_models: () => ["List models"],
    provider_usage: (i) => ["Read plan usage", firstText(i, "provider")],
    plugin_list: () => ["List plugins"],
    plugin_guide: (i) => ["Read plugin guide", firstText(i, "id")],
    plugin_call: (i) => ["Call plugin", [firstText(i, "id"), firstText(i, "method")].filter(Boolean).join(" · ")],
    plugin_task: (i) => [i?.wait ? "Wait for plugin task" : "Read plugin task", [firstText(i, "id"), firstText(i, "task")].filter(Boolean).join(" · ")],
    browser_snapshot: () => ["Read browser page"],
    browser_screenshot: () => ["Screenshot browser"],
    browser_act: (i) => ["Use browser", firstText(i, "action", "kind")],
    browser_eval: () => ["Run script in browser"],
    browser_console: () => ["Read browser console"],
    browser_network: () => ["Read browser network"],
    browser_tabs: () => ["List browser tabs"],
  };

  /** A call to one of Scribe's other tools, read for the step head: { verb, target }. */
  function scribeToolLabel(it) {
    if (it.tool !== "mcp") return null;
    const name = /^Scribe:\s+(\w+)/.exec(it.title || "")?.[1] || /^mcp__scribe__(\w+)$/.exec(it.name || "")?.[1];
    if (!name) return null;
    const input = isRecord(it.input) ? it.input : {};
    const known = SCRIBE_TOOL_LABELS[name];
    if (known) {
      const [verb, target] = known(input);
      return { verb, target: typeof target === "string" ? target.trim() : "" };
    }
    const words = name.replace(/_/g, " ");
    return { verb: words[0].toUpperCase() + words.slice(1), target: pageName(input) };
  }

  /** The new title of a thread_update that only renamed the thread and went through; "" otherwise. */
  function threadRenameTitle(it) {
    if (it.tool !== "mcp" || it.status !== "done" || it.output == null) return "";
    if (!/^Scribe:\s+thread_update\b/.test(it.title || "") && it.name !== "mcp__scribe__thread_update") return "";
    if (isRecord(it.input) && it.input.workspace) return "";
    const said = parseToolJson(it.output)?.title;
    return typeof said === "string" ? /^The thread is now titled “(.*)”\.$/s.exec(said)?.[1] || "" : "";
  }

  /** A tool's input as labelled fields when it is flat (strings, numbers, flags); null otherwise. */
  function fieldsView(input) {
    if (!isRecord(input)) return null;
    const entries = Object.entries(input).filter(([, v]) => v !== undefined && v !== null && v !== "");
    if (!entries.length || entries.length > 12 || entries.some(([, v]) => typeof v === "object")) return null;
    const list = el("div", "ag-fields");
    for (const [k, v] of entries) {
      const text = String(v);
      list.append(el("span", "ag-field-key", k.replace(/_/g, " ")), el("span", "ag-field-value", text.length > 2000 ? `${text.slice(0, 2000)}…` : text));
    }
    return list;
  }

  /** A JSON tool result whose fields are all sentences (Scribe's own replies) as plain lines. */
  function resultText(result) {
    const entries = Object.entries(result);
    if (!entries.length || entries.some(([, v]) => typeof v !== "string")) return "";
    return entries.length === 1 ? entries[0][1] : entries.map(([k, v]) => `${k}: ${v}`).join("\n");
  }

  /** A thread's helper threads (agent_run), oldest first. */
  function helpersOf(id) {
    return [...S.threads.values()].filter((t) => t.helperOf === id).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Threads whose earlier helpers the list shows in full. */
  const helpersShown = new Set();

  /** Folds back what Show more opened, once those rows are out of sight (list closed, filter switched). */
  function resetShowMore() {
    S.groupExtra.clear();
    helpersShown.clear();
  }

  /** A helper the thread list shows under the thread that started it (archived together, so they share a list). */
  function nestsUnder(t) {
    const parent = t.helperOf ? S.threads.get(t.helperOf) : null;
    return Boolean(parent && parent.archived === t.archived);
  }

  /** A helper's name without the "Helper:" its title starts with. */
  function helperName(t) {
    return t.title.replace(/^Helper:\s*/, "") || t.title;
  }

  /** What a working helper is at: the question it waits on, or its live step. */
  function helperStep(t) {
    if (t.status === "waiting") return t.asking?.title ? `Needs your answer: ${t.asking.title}` : "Needs your answer";
    return t.activity?.line || "Starting…";
  }

  /** An agent_run call as one live step: the helper and its model, not the tool's name. Keep in sync with src/agent/activity.ts */
  function helperLine(call) {
    const h = call.thread;
    const task = typeof call.input.task === "string" ? call.input.task.trim().split("\n")[0] : "";
    const name = (h ? helperName(h) : task).slice(0, 120);
    const model = h ? modelLabel(h.provider, h.model) : [call.input.model, call.input.provider].find((v) => typeof v === "string" && v.trim()) || "";
    return ["Helper", name, model].filter(Boolean).join(" · ");
  }

  /** Helpers appear through their parent in the active list, including between parent turns. */
  function activeThreads() {
    return [...S.threads.values()].filter((t) => !t.helperOf).map((t) => {
      const busy = helpersOf(t.id).filter((h) => !h.archived && h.status !== "idle");
      const helper = busy.find((h) => h.status === "waiting") || busy[0];
      if (!helper || t.status === "waiting" || (t.status === "running" && helper.status !== "waiting")) return t;
      return { ...t, status: helper.status, asking: undefined, activity: { line: `Helper · ${helperName(helper)}: ${helperStep(helper)}` } };
    });
  }

  /** An agent_run tool call: its input, its result, and the helper thread it started or sent on (once known). */
  function helperCall(it) {
    if (it.kind !== "tool" || !(/agent_run$/.test(it.name || "") || /agent_run$/.test(it.title || ""))) return null;
    const input = isRecord(it.input) ? it.input : {};
    const existing = typeof input.thread === "string" && Boolean(input.thread.trim());
    let result = parseToolJson(it.output);
    const id = [it.helper, input.thread, result?.thread].find((v) => typeof v === "string" && v.trim()) || "";
    const thread = id ? S.threads.get(id) || null : null;
    const live = thread ? thread.status !== "idle" : it.status === "running" || it.status === "pending";
    // A background launch returns a receipt; the finished helper supplies the report.
    if (!existing && result?.status === "running" && thread?.status === "idle") {
      const detail = S.details.get(id);
      const turn = detail && [...detail.turns.values()].at(-1);
      result = {
        ...result, status: turn?.status || "done", error: turn?.error,
        reply: detail?.items.filter((item) => item.turnId === turn?.id && item.kind === "text").at(-1)?.text,
        files: turn?.files?.map((file) => `${file.status} ${file.path}`),
        tokens: { input: turn?.usage?.inputTokens || 0, output: turn?.usage?.outputTokens || 0 },
      };
    }
    const ended = it.status === "error" || result?.status === "error" ? "error" : result?.status && result.status !== "done" ? "stopped" : "done";
    return { id, input, result, thread, live, existing, state: live ? (thread?.status === "waiting" ? "waiting" : "running") : ended };
  }

  /** The JSON object a page tool returned; its text may carry a guide or note after it. */
  function parseToolJson(output) {
    const text = String(output || "").trim();
    if (!text.startsWith("{")) return null;
    for (const end of [text.length, text.indexOf("\n}") + 2]) {
      if (end < 2) continue;
      try {
        const value = JSON.parse(text.slice(0, end));
        if (isRecord(value)) return value;
      } catch {
        /* try the next cut */
      }
    }
    return null;
  }

  /** One line for a page_action call, e.g. "Moved #12 to Done". Written for Kanban and todo pages; other actions read as "Action #12". */
  function actionSummary(action, args, result, done) {
    const ref = (v) => (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v)) ? `#${v}` : typeof v === "string" ? v : "");
    const item = ref(args.card ?? args.item);
    const quote = (v) => {
      const text = typeof v === "string" ? v.trim() : "";
      return text ? `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”` : "";
    };
    const pick = (past, now) => (done ? past : now);
    switch (action) {
      case "list": {
        const filters = ["column", "label", "assignee", "q"].filter((k) => typeof args[k] === "string" && args[k]).map((k) => `${k} ${args[k]}`);
        return `${pick("Listed", "Listing")} ${args.archived ? "archived " : ""}items${filters.length ? ` · ${filters.join(", ")}` : ""}`;
      }
      case "get":
        return `${pick("Read", "Reading")} ${item}`.trim();
      case "create":
        return [pick("Created", "Creating"), done && isRecord(result) && result.num ? `#${result.num}` : "", quote(args.title), typeof args.column === "string" ? `in ${args.column}` : ""].filter(Boolean).join(" ");
      case "update": {
        if (args.status === null) return `${pick("Cleared the status of", "Clearing the status of")} ${item}`;
        if (isRecord(args.status) && typeof args.status.text === "string") return `${item} status: ${args.status.text}`;
        const fields = Object.keys(args).filter((k) => k !== "card" && k !== "item");
        return `${pick("Updated", "Updating")} ${item}${fields.length ? ` · ${fields.join(", ")}` : ""}`;
      }
      case "comment":
        return `${pick("Commented on", "Commenting on")} ${item}`;
      case "move":
        return `${pick("Moved", "Moving")} ${item}${args.to ? ` to ${args.to}` : ""}`;
      case "claim":
        return `${pick("Claimed", "Claiming")} ${item}${typeof args.text === "string" ? ` · ${args.text}` : ""}`;
      case "release":
        return `${pick("Released", "Releasing")} ${item}${args.to ? ` to ${args.to}` : ""}`;
      case "finish":
        return `${pick("Finished", "Finishing")} ${item}${args.to ? ` to ${args.to}` : ""}`;
      default: {
        const words = action.replace(/[_-]+/g, " ").trim() || "action";
        return `${words[0].toUpperCase()}${words.slice(1)}${item ? ` ${item}` : ""}`;
      }
    }
  }

  /** One page_update op in a short form: "merge cards/num=31 · status, title". */
  function opLine(op) {
    const path = typeof op.path === "string" ? op.path || "(whole state)" : "?";
    const brief = (v) => {
      let text;
      try {
        text = JSON.stringify(v);
      } catch {
        text = String(v);
      }
      return text === undefined ? "" : text.length > 60 ? `${text.slice(0, 60)}…` : text;
    };
    switch (op.op) {
      case "merge":
        return `merge ${path}${isRecord(op.value) ? ` · ${Object.keys(op.value).join(", ")}` : ""}`;
      case "set":
        return `set ${path} = ${brief(op.value)}`;
      case "insert":
        return `insert into ${path}${isRecord(op.value) && (op.value.title || op.value.text) ? ` · ${brief(op.value.title || op.value.text)}` : ""}`;
      case "remove":
        return `remove ${path}`;
      case "move":
        return `move ${path}${op.before ? ` before ${op.before}` : op.after ? ` after ${op.after}` : op.at !== undefined ? ` to ${op.at}` : ""}`;
      case "test":
        return `check ${path} = ${brief(op.value)}`;
      default:
        return `${op.op || "op"} ${path}`;
    }
  }

  /** An old → new snippet pair as a diff file for R.renderDiffFile, with shared leading and trailing lines as context. */
  function snippetDiff(oldText, newText) {
    const a = oldText.split("\n");
    const b = newText === "" ? [] : newText.split("\n");
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    const lines = [];
    let oldNo = 1;
    let newNo = 1;
    for (let i = 0; i < head; i += 1) lines.push({ kind: "ctx", text: a[i], oldNo: oldNo++, newNo: newNo++ });
    for (let i = head; i < a.length - tail; i += 1) lines.push({ kind: "del", text: a[i], oldNo: oldNo++ });
    for (let i = head; i < b.length - tail; i += 1) lines.push({ kind: "add", text: b[i], newNo: newNo++ });
    for (let i = a.length - tail; i < a.length; i += 1) lines.push({ kind: "ctx", text: a[i], oldNo: oldNo++, newNo: newNo++ });
    return { path: "", lines, added: b.length - tail - head, removed: a.length - tail - head, binary: false, status: "M" };
  }

  function jsonText(value) {
    try {
      const text = JSON.stringify(value, null, 2);
      return text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text;
    } catch {
      return String(value);
    }
  }

  function fmtTokens(n) {
    if (!n) return "0";
    if (n < 1000) return String(n);
    if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
    return `${(n / 1_000_000).toFixed(1)}M`;
  }

  function modelLabel(provider, id) {
    return modelInfo(provider, id)?.label || id || "";
  }

  function elapsed(start) {
    const span = el("span", "ag-elapsed", R.duration(Date.now() - start));
    span.dataset.start = String(start);
    return span;
  }

  /** Clock time of a finished turn; tooltip has the full datetime. */
  function finishStamp(ms) {
    const span = el("span", "ag-muted", R.finishTime(ms));
    span.dataset.tooltip = new Date(ms).toLocaleString();
    return span;
  }

  /** Idle threads show when the last turn finished; running ones stay relative. */
  function threadWhenMs(t) {
    return t.status === "idle" && t.finishedAt ? t.finishedAt : t.activityAt;
  }

  function threadWhenText(t) {
    const ms = threadWhenMs(t);
    return t.status === "idle" && t.finishedAt ? R.finishTime(ms) : R.timeAgo(ms);
  }

  function threadWhen(t) {
    const ms = threadWhenMs(t);
    const span = el("span", null, threadWhenText(t));
    span.dataset.tooltip = new Date(ms).toLocaleString();
    return span;
  }

  /** Points a stopwatch span at a start time, or clears it. Returns the span. */
  function setClock(span, start) {
    if (start) {
      span.dataset.start = String(start);
      span.textContent = clockText(Date.now() - start);
    } else {
      delete span.dataset.start;
      span.textContent = "";
    }
    return span;
  }

  /** Elapsed time as a stopwatch, "0:42" or "1:05:09". */
  function clockText(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }

  /** Tool calls running longer than this show how long they have been going, so a stall stands out. */
  const TOOL_TIMER_MS = 60_000;

  /** A running tool's elapsed time: empty until it passes TOOL_TIMER_MS, then ticks with the clocks. */
  function toolTimer(start) {
    const span = el("span", "ag-muted ag-dur ag-tool-timer");
    span.dataset.start = String(start);
    tickToolTimer(span);
    return span;
  }

  function tickToolTimer(span) {
    const ms = Date.now() - Number(span.dataset.start);
    span.textContent = ms >= TOOL_TIMER_MS ? R.duration(ms) : "";
  }

  setInterval(() => {
    for (const span of document.querySelectorAll(".ag-tool-timer[data-start]")) tickToolTimer(span);
    for (const span of document.querySelectorAll(".ag-elapsed[data-start]")) {
      span.textContent = R.duration(Date.now() - Number(span.dataset.start));
    }
    for (const span of document.querySelectorAll(".ag-clock[data-start]")) {
      span.textContent = clockText(Date.now() - Number(span.dataset.start));
    }
  }, 1000);

  /** A chat step: kept or replaced whole when its turn is re-rendered, since its handlers close over its own nodes. */
  const isItemNode = (node) => node.hasAttribute("data-item-id");

  /** A collapsed step's body, built the first time it is opened: node -> fill(). */
  const lazyBodies = new WeakMap();

  function fillLazy(node) {
    const fill = lazyBodies.get(node);
    if (!fill) return;
    lazyBodies.delete(node);
    fill();
  }

  /** Whether a tool step that is not a page write has a body to open: the same tests renderTool's body makes. */
  function toolHasBody(it, children) {
    if (browserOpenInfo(it) && !it.diff && !children?.length) return false;
    const brief = it.tool === "task" && typeof it.input?.prompt === "string";
    if (it.detail && !brief) return true;
    if (it.diff || brief || children?.length) return true;
    if (it.input && (it.tool === "mcp" || it.tool === "other" || it.tool === "fetch" || it.tool === "task")) return true;
    return Boolean(it.output && it.tool !== "read" && !it.task?.background);
  }

  const NO_CHILDREN = new Map();

  /** Classes renderGroup sets by where a step sits; a kept step's stand-in takes them again. */
  const PLACE_CLASSES = ["ag-step-last", "ag-answer-earlier"];

  /** What an item's step shows, as a string: equal strings render the same. */
  function itemSig(it, byParent) {
    if (it.kind === "component") return JSON.stringify([it.id, it.html, it.title, it.status]);
    const children = it.kind === "tool" && it.toolId ? byParent.get(it.toolId) : null;
    const page = it.kind === "tool" ? pageTool(it) : null;
    const browser = it.kind === "tool" ? browserOpenInfo(it) : null;
    return JSON.stringify([it, page?.title, browser && latestBrowserOpenId(it.threadId) === it.id, children?.map((child) => itemSig(child, byParent))]);
  }

  /** Text typed into a waiting card (an approval's or a page ask's note, a plan's change request), kept across re-renders. */
  const cardNotes = new Map();

  function keepNote(input, key) {
    input.value = cardNotes.get(key) || "";
    input.addEventListener("input", () => {
      if (input.value) cardNotes.set(key, input.value);
      else cardNotes.delete(key);
    });
    return input;
  }

  const mdCtx = {
    resolvePages: (targets) => app()?.resolvePages?.(targets) || {},
    resolveLinks: (targets) => app()?.resolveLinks?.(targets) || Promise.resolve({}),
    codeRef: (head, ref) => window.scribeIntegrations?.decorateRef(head, () => codeRefSource(head), ref, notice),
  };

  /** The chat a code reference is shown in: its paths are relative to that thread's workspace. */
  function codeRefSource(node) {
    if (!node.isConnected) return null;
    const shown = views().filter((view) => view.root?.contains(node));
    const view = shown.find((v) => !shown.some((o) => o !== v && v.root.contains(o.root)));
    return view?.threadId ? { threadId: view.threadId, workspace: true } : null;
  }

  function onLinkClick(event) {
    if (event.defaultPrevented || (event.type === "auxclick" ? event.button !== 1 : event.button !== 0)) return;
    const board = event.target.closest?.(".ag-board-link");
    if (board) {
      event.preventDefault();
      app()?.openLink(board.dataset.boardTarget, event, { mode: board.dataset.boardMode || null });
      return;
    }
    const web = event.target.closest?.("a.ag-web-link");
    if (web) {
      event.preventDefault();
      app()?.openLink(web.dataset.webHref, event);
    }
  }

  function preventLinkAutoscroll(event) {
    if (event.button === 1 && event.target.closest?.(".ag-board-link, a.ag-web-link")) event.preventDefault();
  }

  /* ---------- thread list ---------- */

  function newThreadMenu(anchor, view) {
    const tab = activeTab();
    const items = [{ header: "New thread for" }];
    if (tab) items.push({ label: tab.title, detail: "This page (Board)", icon: "page", run: () => view.startDraft({ kind: "page", ref: tab.id }) });
    if (tab?.folderId) items.push({ label: folderPath(tab.folderId), detail: "This folder", icon: "folder", run: () => view.startDraft({ kind: "folder", ref: tab.folderId }) });
    items.push({ label: "Global", detail: "Not tied to a page or folder", icon: "globe", run: () => view.startDraft({ kind: "global", ref: null }) });
    items.push({ separator: true });
    for (const dir of recentWorkspaceDirs(null)) {
      items.push({ label: R.basename(dir), detail: dir, icon: "box", run: () => view.startDraft({ kind: "global", ref: null }, { cwd: dir, mode: "code" }) });
    }
    items.push({
      label: "Another workspace…",
      icon: "folder",
      run: async () => {
        const dir = await pickWorkspace(null);
        if (dir) view.startDraft({ kind: "global", ref: null }, { cwd: dir, mode: "code" });
      },
    });
    openMenu(anchor, items, { width: 280 });
  }

  function groupKey(thread) {
    if (S.filter === "workspaces") {
      const dir = workspaceDir(thread);
      return dir ? `ws:${dirKey(dir)}` : "ws";
    }
    if (S.filter === "here") return hereGroup(thread) || "global";
    const s = thread.scope;
    if (s.kind === "global") return "global";
    // Threads of deleted pages and folders share one group rather than a Missing page each (#1036).
    if (homeGone(s)) return "deleted";
    return `${s.kind}:${s.ref}`;
  }

  /** The thread's page or folder is gone (deleted, or in the Trash). */
  function homeGone(scope) {
    if (scope.kind === "page") return !app()?.findAnyTab?.(scope.ref);
    if (scope.kind === "folder") return !(app()?.folders?.() || []).some((f) => f.id === scope.ref);
    return false;
  }

  /** A page's folder and the folders above it, nearest first. */
  function folderChain(folderId) {
    const byId = new Map((app()?.folders?.() || []).map((f) => [f.id, f]));
    const ids = [];
    for (let cur = folderId ? byId.get(folderId) : null; cur && ids.length < 50; cur = cur.parentId ? byId.get(cur.parentId) : null) ids.push(cur.id);
    return ids;
  }

  /**
   * Rank of each list group, lower first; ties keep the list's order (#1096). Here ranks by what is on screen;
   * Workspaces puts the focused page's workspace first, then latest activity; All and Archived go by latest
   * activity only (Archived: archive time when newer).
   */
  function groupOrder(groups) {
    if (S.filter === "here") return groupRanker();
    const latest = new Map([...groups].map(([key, members]) => [key, Math.max(...members.map(listTime))]));
    const focusWs = S.filter === "workspaces" && activeTab()?.workspace ? `ws:${dirKey(activeTab().workspace)}` : null;
    // Workspace keys are ws:<dir>; No workspace ("ws") stays last.
    return (key) => (key === focusWs ? -1e15 : key === "ws" ? 1e15 : 0) - latest.get(key) / 1e6;
  }

  /**
   * Rank of a list group by what the user is looking at (#855), the same on every filter:
   * the focused page, its workspace, other pages on screen (split, peek), their workspaces,
   * the focused page's folders, the others' folders, Global, pages in the tab strip,
   * then the remaining workspaces, pages and folders. Ties keep the list's own order.
   */
  function groupRanker() {
    const focused = activeTab();
    const findTab = app()?.findAnyTab || (() => null);
    const shown = (app()?.shownIds?.() || []).filter((id) => id !== focused?.id).map(findTab).filter(Boolean);
    const shownIds = new Set(shown.map((t) => t.id));
    const stripIds = new Set((app()?.tabs?.() || []).map((t) => t.id));
    const wsOf = (tabs) => new Set(tabs.map((t) => t.workspace).filter(Boolean).map(dirKey));
    const focusWs = wsOf(focused ? [focused] : []);
    const shownWs = wsOf(shown);
    const focusFolders = folderChain(focused?.folderId);
    const shownFolders = new Set(shown.flatMap((t) => folderChain(t.folderId)));
    return (key) => {
      if (key === "global") return 7;
      const at = key.indexOf(":");
      const kind = at === -1 ? key : key.slice(0, at);
      const ref = at === -1 ? "" : key.slice(at + 1);
      if (kind === "page") return ref === focused?.id ? 1 : shownIds.has(ref) ? 3 : stripIds.has(ref) ? 8 : 10;
      // The page's own folder before the ones above it.
      if (kind === "folder") return focusFolders.includes(ref) ? 5 + focusFolders.indexOf(ref) / 100 : shownFolders.has(ref) ? 6 : 11;
      if (kind === "ws" || kind === "workspace") {
        // "ws" alone is No workspace, and an empty workspace ref is No scope: both go last.
        if (!ref || ref === "null") return 12;
        const dk = dirKey(ref);
        return focusWs.has(dk) ? 2 : shownWs.has(dk) ? 4 : 9;
      }
      return 12;
    };
  }

  function groupTitle(thread) {
    if (S.filter === "workspaces") {
      const dir = workspaceDir(thread);
      return { icon: dir ? "box" : "close", text: dir ? R.basename(dir) || dir : "No workspace", kind: "Workspace" };
    }
    // Here keeps the page's own group for the thread that made it, and groups the page's workspace by folder.
    const here = S.filter === "here" ? hereGroup(thread) : null;
    if (here?.startsWith("ws:")) {
      const dir = activeTab()?.workspace;
      return { icon: "box", text: R.basename(dir) || dir, kind: "Workspace" };
    }
    const s = here?.startsWith("page:") ? { kind: "page", ref: here.slice(5) } : thread.scope;
    if (groupKey(thread) === "deleted") return { icon: "trash", text: "Pages and folders", kind: "Deleted" };
    const label = scopeLabel(s);
    const kind = s.kind === "page" ? "Page" : s.kind === "folder" ? "Folder" : s.kind === "workspace" ? "Workspace" : "Global";
    return { icon: label.icon, text: s.kind === "global" ? "Global" : label.text, kind };
  }

  /**
   * Draft for a new thread in a list group: the group's Scribe scope, with the settings of the
   * group's latest thread (threads a person started win over page-launched ones). Workspace groups
   * start Global (page tools, all-thread access) in Code mode with that folder as cwd; app scope
   * None is opt-in.
   */
  function groupDraft(key) {
    const members = [...S.threads.values()].filter((t) => !t.archived && !t.temporary && groupKey(t) === key);
    const last = (members.some((t) => !t.fromPage) ? members.filter((t) => !t.fromPage) : members).sort((a, b) => b.activityAt - a.activityAt)[0];
    if (!last) return null;
    const dir = S.filter === "workspaces" ? workspaceDir(last) : key.startsWith("ws:") ? activeTab()?.workspace || null : null;
    const scope = dir ? { kind: "global", ref: null } : key.startsWith("page:") ? { kind: "page", ref: key.slice(5) } : { ...last.scope };
    const settings = { mode: dir ? "code" : last.mode, customMode: dir ? null : last.custom?.id ?? null, web: last.web, cwd: dir || homeDir(last), useWorktree: Boolean(last.useWorktree) };
    if (providerAvailable(last.provider)) {
      Object.assign(settings, { provider: last.provider, model: last.model, effort: last.effort, modelParams: { ...(last.modelParams || {}) }, approval: last.approval });
    }
    return { scope, settings };
  }

  /** A switch in a thread list's toolbox row. flip toggles the setting and returns its new value. */
  function listSwitch(label, on, flip, tip) {
    const sw = button("", "ag-switch-btn", (event) => {
      event.currentTarget.setAttribute("aria-checked", String(flip()));
    }, tip);
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", String(on));
    sw.append(el("span", "ag-switch"), el("span", null, label));
    return sw;
  }

  const WORKERS_TIP = "Running workers and workers waiting for input always show. This also shows inactive threads started by a page (board workers).";

  /** The Workers switch for the sidebar and full-window list, or (dock) the floating chat's picker. */
  function showWorkersToggle(changed, dock = false) {
    const key = dock ? "dockHidePageThreads" : "hidePageThreads";
    return listSwitch("Workers", !S[key], () => {
      S[key] = !S[key];
      localStorage.setItem(dock ? LS.dockHidePage : LS.hidePage, S[key] ? "1" : "0");
      if (!dock) renderLists();
      changed?.();
      return !S[key];
    }, WORKERS_TIP);
  }

  /**
   * How working thread rows show (#836), chosen in Settings (scribe.workingFx). Classic ones are CSS on the
   * row; shader ones draw with one WebGL canvas over each thread list, painting the working rows only, so
   * many working threads cost one draw call. The first shader entry's mode is 0, and so on (MODE in FS).
   */
  const WORKING_FX_KEY = "scribe.workingFx";
  const WORKING_FX = [
    { id: "shimmer", name: "Shimmer", kind: "css", about: "A soft light sweeps across the row." },
    { id: "comet-css", name: "Comet", kind: "css", about: "A spark runs around the row's outline." },
    { id: "edge", name: "Edge glow", kind: "gl", mode: 0, about: "Light flows along the bottom edge, with a soft glow at the left." },
    { id: "comet", name: "Comet", kind: "gl", mode: 1, about: "A spark with a fading tail runs around the row's outline." },
    { id: "scan", name: "Scan line", kind: "gl", mode: 2, about: "A soft vertical light passes along the row now and then." },
    { id: "motes", name: "Drifting motes", kind: "gl", mode: 3, about: "Tiny twinkling specks drift over a faint glow at the bottom." },
  ];
  const WORKING_FX_DEFAULT = "motes";

  function workingFx() {
    const stored = (window.scribeAppearance || localStorage).getItem(WORKING_FX_KEY);
    return WORKING_FX.find((fx) => fx.id === stored) || WORKING_FX.find((fx) => fx.id === WORKING_FX_DEFAULT);
  }

  const rowGlow = (() => {
    const MAX = 16;
    const VS = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
    // u_c1..3 are the theme's effect colours (glfx.js palette); c is the base, hi a lighter highlight.
    const FS = `precision highp float;
uniform float t;uniform vec4 rects[${MAX}];uniform int n;uniform float dpr;uniform vec3 u_c2,u_c3;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*vn(p);p*=2.03;a*=.5;}return s;}
float sdr(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
float per(vec2 q,vec2 s){float dl=q.x,dr=s.x-q.x,db=q.y,dt=s.y-q.y;float mn=min(min(dl,dr),min(db,dt));
if(mn==db)return q.x;if(mn==dr)return s.x+q.y;if(mn==dt)return 2.*s.x+s.y-q.x;return 2.*s.x+2.*s.y-q.y;}
void main(){vec2 p=gl_FragCoord.xy;vec4 o=vec4(0.);vec3 c=u_c3;vec3 hi=mix(u_c2,vec3(1.),.55);
for(int i=0;i<${MAX};i++){if(i>=n)break;vec4 r=rects[i];float fi=float(i);
float d=sdr(p-(r.xy+r.zw*.5),r.zw*.5,8.*dpr);float m=clamp(.5-d,0.,1.);if(m<=0.)continue;
vec2 q=(p-r.xy)/dpr;vec2 sz=r.zw/dpr;float ed=max(-d/dpr,0.);vec3 col=c;float a=0.;
#if MODE==0
float f=fbm(vec2(q.x/64.-t*.8,t*.2+fi));float g=exp(-q.y/sz.y*7.)*(.3+.9*f);float l=exp(-q.x/5.);
col=mix(c,hi,f);a=.5*g+.35*l*(.6+.4*sin(t*2.5));
#elif MODE==1
float P=2.*(sz.x+sz.y);float s=per(q,sz);float bh=mod(mod(t*150.+fi*260.,P)-s,P);
float tail=exp(-bh/80.);float head=exp(-bh/5.);float ln=exp(-ed/1.3);float halo=exp(-ed/6.);
col=mix(c,mix(hi,vec3(1.),.5),.7*head);a=tail*(.7*ln+.18*halo)+.35*head*halo+.05*ln;
#elif MODE==2
float sx=mod(t*110.+fi*170.,sz.x+160.)-80.;float dx=q.x-sx;
float beam=exp(-dx*dx/300.);float trail=dx<0.?exp(dx/70.):0.;float yv=abs(q.y/sz.y-.5)*2.;
col=mix(c,hi,.6*beam);a=(.38*beam+.14*trail)*(.3+.7*yv*yv)+.06*exp(-q.y/2.)+.05*exp(-ed/1.2);
#else
float cs=13.;vec2 gr=(q-vec2(t*16.,t*3.5))/cs;vec2 ce=floor(gr);vec2 f=fract(gr);
float rn=h(ce+fi*7.3);vec2 pp=.2+.6*vec2(h(ce+vec2(.31,.7)),h(ce+vec2(.83,.19)));
float dd=length((f-pp)*cs);float sp=step(.6,rn)*exp(-dd*dd/1.8)*(.55+.45*sin(t*2.3+rn*40.));
col=mix(c,mix(hi,vec3(1.),.5),sp);a=.85*sp+.07*exp(-q.y/3.)+.05*exp(-q.x/8.);
#endif
a=clamp(a,0.,1.)*m;o.rgb+=col*a;o.a+=a;}
gl_FragColor=vec4(min(o.rgb,vec3(1.)),min(o.a,1.));}`;
    const hosts = new Map();
    let raf = 0;
    let last = 0;
    let broken = false;

    function drop(host) {
      const g = hosts.get(host);
      if (!g) return;
      hosts.delete(host);
      g.dead = true;
      g.cv.remove();
      g.gl.getExtension("WEBGL_lose_context")?.loseContext();
      host.classList.remove("ag-glow-gl");
    }

    /** A canvas per host and look: a WebGL context keeps the one shader it was made with. */
    function setup(host, mode) {
      const cv = el("canvas", "ag-glow");
      cv.dataset.key = "glow";
      const gl = cv.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false, depth: false, powerPreference: "low-power" });
      if (!gl) return null;
      const shader = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      };
      const pr = gl.createProgram();
      gl.attachShader(pr, shader(gl.VERTEX_SHADER, VS));
      gl.attachShader(pr, shader(gl.FRAGMENT_SHADER, `#define MODE ${mode}\n${FS}`));
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
      gl.useProgram(pr);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const u = (name) => gl.getUniformLocation(pr, name);
      const g = { cv, gl, mode, list: null, dead: false, u: { t: u("t"), rects: u("rects[0]"), n: u("n"), dpr: u("dpr"), c2: u("u_c2"), c3: u("u_c3") } };
      // A lost context (GPU reset) drops to the CSS look for good rather than retrying every frame.
      cv.addEventListener("webglcontextlost", () => {
        if (g.dead) return;
        broken = true;
        for (const h of [...hosts.keys()]) drop(h);
      });
      if (getComputedStyle(host).position === "static") host.style.position = "relative";
      return g;
    }

    function draw(g, ms) {
      const { cv, gl, u, list } = g;
      const dpr = window.devicePixelRatio || 1;
      const w = list.clientWidth;
      const hgt = list.clientHeight;
      // Over the list's visible box, so rows scrolled out of it are cut off with it.
      cv.style.left = `${list.offsetLeft + list.clientLeft}px`;
      cv.style.top = `${list.offsetTop + list.clientTop}px`;
      cv.style.width = `${w}px`;
      cv.style.height = `${hgt}px`;
      const cw = Math.round(w * dpr);
      const ch = Math.round(hgt * dpr);
      if (cv.width !== cw || cv.height !== ch) {
        cv.width = cw;
        cv.height = ch;
        gl.viewport(0, 0, cw, ch);
      }
      const box = list.getBoundingClientRect();
      const x0 = box.left + list.clientLeft;
      const y0 = box.top + list.clientTop;
      const rects = new Float32Array(MAX * 4);
      let n = 0;
      for (const row of list.querySelectorAll(".ag-row.s-running")) {
        const r = row.getBoundingClientRect();
        if (n === MAX || r.bottom < y0 || r.top > y0 + hgt || !r.height) continue;
        rects.set([(r.left - x0) * dpr, (y0 + hgt - r.bottom) * dpr, r.width * dpr, r.height * dpr], n * 4);
        n++;
      }
      const colours = window.scribeGL?.palette() || { u_c2: [0.58, 0.3, 0.98], u_c3: [0.32, 0.64, 1] };
      gl.uniform4fv(u.rects, rects);
      gl.uniform1i(u.n, n);
      gl.uniform1f(u.dpr, dpr);
      gl.uniform1f(u.t, ms / 1000);
      gl.uniform3fv(u.c2, colours.u_c2);
      gl.uniform3fv(u.c3, colours.u_c3);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (n) gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function frame(ms) {
      raf = 0;
      let busy = false;
      const due = ms - last >= 33;
      if (due) last = ms;
      for (const [host, g] of hosts) {
        if (!host.isConnected) {
          drop(host);
          continue;
        }
        const on = Boolean(g.list?.isConnected && g.list.offsetParent && g.list.querySelector(".ag-row.s-running"));
        g.cv.hidden = !on;
        if (!on) continue;
        busy = true;
        if (due) draw(g, ms);
      }
      if (busy) raf = requestAnimationFrame(frame);
    }

    return {
      /** The canvas to keep among the host's children, once the host has one. */
      nodes(host) {
        const g = hosts.get(host);
        return g ? [g.cv] : [];
      },
      /**
       * After a render: mark the host with its look (fx, default the setting) and, for a shader look, draw
       * its working rows, starting the loop if it stopped. Without WebGL or motion the CSS fallback shows.
       */
      watch(host, list, fx = workingFx()) {
        host.dataset.workingFx = fx.id;
        if (fx.kind !== "gl" || broken || window.scribeGL?.disabled() || !window.scribeMotion?.enabled()) {
          drop(host);
          return;
        }
        let g = hosts.get(host);
        if (g && g.mode !== fx.mode) {
          drop(host);
          g = null;
        }
        if (!g) {
          g = setup(host, fx.mode);
          if (!g) {
            broken = true;
            return;
          }
          hosts.set(host, g);
          g.cv.hidden = true;
          host.append(g.cv);
          host.classList.add("ag-glow-gl");
        }
        g.list = list;
        if (!raf) raf = requestAnimationFrame(frame);
      },
      drop,
    };
  })();

  /** Settings > Working threads: every look running on sample rows; a click picks one. */
  function openWorkingFxPicker() {
    const dialog = el("dialog", "confirm working-fx-picker");
    dialog.setAttribute("aria-label", "Working threads");
    const close = button("Done", "", () => dialog.close());
    const body = el("div", "working-fx-sections");
    dialog.append(el("h3", null, "Working threads"), body, close);
    const hosts = [];
    const sample = () => {
      const list = el("div", "ag-list");
      const row = (title, meta, cls = "") => {
        const r = el("div", `ag-row s-running${cls}`);
        const main = el("span", "ag-row-main");
        main.append(el("span", "ag-row-title", title));
        if (meta) main.append(el("span", "ag-row-meta", meta));
        r.append(main);
        return r;
      };
      const helpers = el("div", "ag-row-helpers");
      helpers.append(row("Audit the CSS"));
      list.append(row("Thread list style improvements", "Opus · now"), helpers);
      return list;
    };
    const mark = () => {
      const current = workingFx().id;
      for (const b of body.querySelectorAll("button[data-fx]")) b.setAttribute("aria-pressed", String(b.dataset.fx === current));
    };
    for (const [kind, title, note] of [
      ["css", "Classic", "CSS animation: lightest on the GPU and battery."],
      ["gl", "Shaders", "WebGL: one canvas per thread list draws all working rows, about 30 fps while any show."],
    ]) {
      const section = el("section", "working-fx-section");
      const grid = el("div", "working-fx-grid");
      section.append(el("h4", null, title), el("p", "working-fx-note", note), grid);
      for (const fx of WORKING_FX.filter((item) => item.kind === kind)) {
        const pick = button("", "working-fx-option", () => {
          (window.scribeAppearance || localStorage).setItem(WORKING_FX_KEY, fx.id);
          mark();
          window.dispatchEvent(new Event("scribe:working-fx"));
        });
        pick.dataset.fx = fx.id;
        const host = el("div", "working-fx-preview");
        const list = sample();
        host.append(list);
        pick.append(host, el("span", "working-fx-name", fx.name), el("span", "working-fx-about", fx.about));
        grid.append(pick);
        hosts.push([host, list, fx]);
      }
      body.append(section);
    }
    mark();
    document.body.append(dialog);
    dialog.showModal();
    for (const [host, list, fx] of hosts) rowGlow.watch(host, list, fx);
    dialog.addEventListener("close", () => {
      for (const [host] of hosts) rowGlow.drop(host);
      dialog.remove();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
  }

  /** The settings row's button names the current look and opens the picker. */
  function renderWorkingFxSetting() {
    const trigger = document.getElementById("working-fx");
    if (!trigger) return;
    trigger.textContent = `${workingFx().name}${workingFx().kind === "gl" ? " (shader)" : ""}`;
    trigger.onclick = openWorkingFxPicker;
  }
  renderWorkingFxSetting();

  const RECENT_THREAD_MS = 8 * 60 * 60 * 1000;
  const RECENT_TIP = "Up to five threads you sent to, answered or have an unsent draft in from the last eight hours, from every scope. Opening a thread does not count, and an emptied draft no longer does. This switch applies only to this list.";

  /** The later of the user's last send or answer and their current draft's last edit. */
  function recentInteractionAt(t) {
    const hasDraft = t.draft?.text?.trim() || t.draft?.context?.length;
    // A draft saved before drafts kept their time: an unsent thread's update time is when it was saved.
    // Threads with turns move updatedAt on agent activity, so their old drafts do not count.
    const draftAt = !hasDraft ? 0 : t.draft.at || (!t.stats?.turns ? t.updatedAt || t.createdAt : 0);
    return Math.max(t.interactedAt || 0, draftAt || 0);
  }

  /** Each list keeps its own Recent switch: "sidebar", "full" or "dock". */
  function recentOn(list) {
    return localStorage.getItem(`scribe.agent.recent.${list}`) === "1";
  }
  function setRecentOn(list, on) {
    if (on) localStorage.setItem(`scribe.agent.recent.${list}`, "1");
    else localStorage.removeItem(`scribe.agent.recent.${list}`);
  }

  function recentThreads(now = Date.now()) {
    return [...S.threads.values()]
      .filter((t) => !t.archived && !t.temporary && recentInteractionAt(t) && now - recentInteractionAt(t) < RECENT_THREAD_MS)
      .sort((a, b) => recentInteractionAt(b) - recentInteractionAt(a))
      .slice(0, 5);
  }

  /** Threads a usage limit stopped that the user has not continued or dismissed yet, newest first. */
  function limitStoppedThreads() {
    return [...S.threads.values()]
      .filter((t) => !t.archived && !t.helperOf && !t.fromPage && (waitingAsk(t)?.kind === "limit" || t.limitQueued))
      .sort((a, b) => b.activityAt - a.activityAt);
  }

  function renderThreadList(container, { onPick, currentId, onNew, onNewIn, recentList }) {
    // Thread updates re-render the list; typing in its search box keeps the focus and the highlighted row.
    const oldSearch = container.querySelector(".ag-list-top input[type=search]");
    const hadFocus = Boolean(oldSearch) && document.activeElement === oldSearch;
    const caret = hadFocus ? [oldSearch.selectionStart, oldSearch.selectionEnd] : null;
    const top = container.querySelector(":scope > .ag-list-top") || el("div", "ag-list-top");
    const search = oldSearch || el("input", "ag-input small");
    search.type = "search";
    search.placeholder = "Search threads";
    // Our own clear button over the field's whole right end: the native one only reacts on its glyph (#1096).
    let searchBox = search.parentElement?.classList.contains("ag-search") ? search.parentElement : null;
    if (!searchBox) {
      searchBox = el("div", "ag-search");
      const clear = button("", "ag-search-clear", () => {
        search.value = "";
        search.dispatchEvent(new Event("input"));
        search.focus();
      }, "Clear search", false);
      clear.tabIndex = -1;
      // Keep the focus in the field.
      clear.onmousedown = (event) => event.preventDefault();
      searchBox.append(search, clear);
    }
    search.value = S.search;
    search.oninput = () => {
      const was = Boolean(S.search.trim());
      S.search = search.value;
      container.dataset.activeId = "";
      // Searching swaps the list toggles for the search settings.
      if (was !== Boolean(S.search.trim())) renderLists();
      else container.agFill();
      void searchMessages(S.search).then((fresh) => fresh && renderLists());
    };
    // Up and Down move a highlight through the rows; Enter opens the highlighted thread. The highlight
    // shows from the first arrow press until the search box next gets the focus.
    const rows = () => [...list.querySelectorAll("button.ag-row")];
    const highlight = (at, scroll = true) => {
      const items = rows();
      if (!items.length) return;
      const i = ((at % items.length) + items.length) % items.length;
      items.forEach((row, j) => row.classList.toggle("ag-row-active", j === i));
      container.dataset.activeId = items[i].dataset.id;
      if (scroll) items[i].scrollIntoView({ block: "nearest" });
    };
    search.onkeydown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const items = rows();
        if (!container.classList.contains("ag-list-kb")) {
          container.classList.add("ag-list-kb");
          // The first press shows the row Enter opens before it moves on.
          const shown = items.findIndex((row) => row.classList.contains("ag-row-active"));
          if (shown >= 0) {
            items[shown].scrollIntoView({ block: "nearest" });
            return;
          }
        }
        const at = items.findIndex((row) => row.classList.contains("ag-row-active"));
        highlight(at < 0 ? (event.key === "ArrowDown" ? 0 : -1) : at + (event.key === "ArrowDown" ? 1 : -1));
      } else if (event.key === "Enter") {
        event.preventDefault();
        const items = rows();
        (items.find((row) => row.classList.contains("ag-row-active")) || items[0])?.click();
      }
    };
    syncSpaceList();
    const seg = el("div", "ag-seg small");
    for (const [id, label] of [
      ["here", "Here"],
      ["recent", "Recent"],
      ["workspaces", "Workspaces"],
      ["all", "All"],
      // Rarely used: an icon only.
      ["archived", icon("archive")],
    ]) {
      const tip = typeof label === "string" ? undefined : "Archived threads";
      seg.append(
        button(label, `ag-seg-btn${S.filter === id ? " on" : ""}${typeof label === "string" ? "" : " icon"}`, () => {
          S.filter = id;
          resetShowMore();
          saveSpaceList();
          renderLists();
        }, tip)
      );
    }
    const newBtn = button("", "ag-btn small primary ag-new", (event) => onNew(event.currentTarget));
    newBtn.append(icon("plus"), el("span", null, "New"));
    // Toolbox row above the threads: list toggles that change which rows show, or how.
    const tools = el("div", "ag-list-tools");
    const space = S.listSpace
      ? listSwitch("Space", S.spaceOnly, () => {
          S.spaceOnly = !S.spaceOnly;
          saveSpaceList();
          renderLists();
          return S.spaceOnly;
        }, "Only threads started in this space, here and in the floating chat")
      : null;
    const compact = listSwitch("Compact", compactThreads(), () => {
      sharedPrefs().setItem(LS.compact, compactThreads() ? "0" : "1");
      renderLists();
      return compactThreads();
    }, "Each thread shows only its title, provider, status and changes, in a smaller font with less spacing");
    const recent = listSwitch("Recent", recentOn(recentList), () => {
      const on = !recentOn(recentList);
      setRecentOn(recentList, on);
      container.agFill();
      return on;
    }, RECENT_TIP);
    if (S.search.trim()) {
      // While searching, the search settings take the toggles' place (#1096).
      const rank = el("select");
      for (const r of SEARCH_RANKS) {
        const opt = el("option", null, r.label);
        opt.value = r.id;
        opt.dataset.tooltip = r.tip;
        rank.append(opt);
      }
      rank.value = searchRank();
      rank.setAttribute("aria-label", "Order results by");
      rank.onchange = () => {
        localStorage.setItem(LS.searchRank, rank.value);
        container.agFill();
      };
      // The app's own dropdown, as elsewhere in Scribe.
      const picker = window.createSelect ? window.createSelect(rank) : rank;
      picker.classList.add("ag-search-rank");
      const helpers = listSwitch("Helpers", searchHelpers(), () => {
        localStorage.setItem(LS.searchHelpers, searchHelpers() ? "0" : "1");
        container.agFill();
        return searchHelpers();
      }, "Also find helper threads, the chats another thread handed work to");
      tools.append(el("span", "ag-list-tools-label", "Order"), picker, helpers, showWorkersToggle());
    } else {
      // Threads started in the active space (#260), once the user has spaces. The floating chat follows it too.
      if (space) tools.append(space);
      tools.append(showWorkersToggle(), compact);
      // The Recent filter is that list already.
      if (S.filter !== "recent") tools.append(recent);
    }
    // Searching: Order, Helpers, then Space (#1096).
    if (space && S.search.trim()) tools.append(space);
    const oldTools = top.querySelector(".ag-list-tools");
    if (oldTools) window.scribeSyncChildren(oldTools, [...tools.childNodes]);
    window.scribeSyncChildren(top, [searchBox, seg, newBtn, oldTools || tools, ...movedBanners()]);
    // The list and its unchanged rows stay in the page: a rebuilt row loses its hover and blinks (#407).
    const list = container.querySelector(":scope > .ag-list") || el("div", "ag-list");
    // Keep the floating scrollbar's surface class when refreshing the existing list.
    list.classList.toggle("compact", compactThreads());
    window.scribeSyncChildren(container, [top, list, ...rowGlow.nodes(container)]);
    // Rows, groups and sections are keyed (#929): each stays in the page while its key is listed and only what
    // changed on it is set, so a running thread's row keeps its hover as its status changes. Their handlers close
    // over the key; what may change between renders (the pick callback) they read from ctx.
    const ctx = container.agCtx || (container.agCtx = {});
    Object.assign(ctx, { onPick, onNewIn, fill: () => container.agFill() });
    const fill = () => {
      for (const row of list.querySelectorAll(".ag-row-active")) row.classList.remove("ag-row-active");
      const out = [];
      collect(out);
      window.scribeKeyedList(list, out);
      const at = rows().findIndex((row) => row.dataset.id === container.dataset.activeId);
      highlight(Math.max(0, at), false);
      rowGlow.watch(container, list);
      clearTimeout(container.agRecentTimer);
      if (recentOn(recentList)) {
        const expiry = Math.min(...recentThreads().map((t) => recentInteractionAt(t) + RECENT_THREAD_MS));
        if (Number.isFinite(expiry)) container.agRecentTimer = setTimeout(() => {
          if (container.isConnected) container.agFill();
        }, Math.max(1, expiry - Date.now()));
      }
    };
    container.agFill = fill;
    const row = (t, label) => threadItem(t, t.id === currentId, ctx, label);
    const collect = (out) => {
      const q = S.search.trim().toLowerCase();
      if (recentOn(recentList) && S.filter !== "recent") {
        let recent = recentThreads();
        if (q) recent = rankedThreads(recent, q).map((row) => row.thread).sort((a, b) => recentInteractionAt(b) - recentInteractionAt(a));
        // Nothing recent (or nothing matching the search): leave the section out.
        if (recent.length) {
          out.push(
            listHeading("recent-heading", "Recent"),
            keyedBox("recent-body", "ag-list-group-body ag-list-recent", recent.map((t) => row(t)))
          );
        }
      }
      // Threads a usage limit stopped (#951), from every scope, until continued or dismissed.
      let stopped = limitStoppedThreads();
      if (q) stopped = rankedThreads(stopped, q).map((row) => row.thread);
      if (stopped.length) {
        const items = [];
        for (const t of stopped) {
          const pending = waitingAsk(t)?.kind === "limit" ? t.asking : null;
          const card = pending || t.limitQueued;
          const kind = pending ? "pending" : "queued";
          items.push(row(t), {
            key: `limit:${t.id}:${kind}:${card.itemId}:${JSON.stringify(pending?.switchTo ?? null)}`,
            create: () => {
              const line = el("div", "ag-list-limit-line");
              line.append(el("span", "ag-list-limit-text"), limitButtons(t.id, card.itemId, kind, null, pending?.switchTo));
              return line;
            },
            update: (line) => {
              const text = card.resetsAt <= Date.now() ? (pending ? "Usage has reset" : "Continuing soon") : `${pending ? "Resets" : "Continues"} ${R.finishTime(card.resetsAt)}`;
              const span = line.firstChild;
              if (span.textContent !== text) span.textContent = text;
            },
          });
        }
        out.push(listHeading("limit-heading", "Out of usage"), keyedBox("limit-body", "ag-list-group-body ag-list-limit", items));
      }
      let threads = [...S.threads.values()].filter((t) => !t.temporary && (S.filter === "archived" ? t.archived : !t.archived));
      if (S.filter === "here") threads = threads.filter(hereMatch);
      const spaceId = spaceFilterId();
      if (spaceId) threads = threads.filter((t) => t.space === spaceId);
      // Threads with no scope at all group here too, under No workspace.
      // A search from Workspaces finds every thread; only Here keeps to its own (#1096).
      if (S.filter === "workspaces" && !q) threads = threads.filter((t) => workspaceDir(t) || t.scope.kind === "workspace");
      if (q && !searchHelpers()) threads = threads.filter((t) => !t.helperOf);
      // Workers off: a search leaves out idle worker threads too, as the list does (#1096).
      if (q && S.hidePageThreads) threads = threads.filter((t) => !t.fromPage || t.status !== "idle" || t.pinned || t.id === currentId);
      const hiddenDirs = hiddenWorkspaceKeys();
      if (q) threads = rankedThreads(threads, q, searchRank()).map((row) => row.thread);
      // A hidden workspace's threads only come up in a search.
      else threads = threads.filter((t) => !inHiddenWorkspace(t, hiddenDirs, S.filter === "workspaces"));
      // A helper sits under the thread that started it. A search lists them like any thread.
      if (!q) threads = threads.filter((t) => !nestsUnder(t));
      if (!q) threads.sort((a, b) => (b.pinned ? 1e15 : 0) + listTime(b) - (a.pinned ? 1e15 : 0) - listTime(a));
      // Archived starts with the hidden workspaces: the folders alone, to show again or delete.
      const hiddenList = S.filter === "archived" && !q ? prefs().hiddenWorkspaces || [] : [];
      if (hiddenList.length) {
        out.push(listHeading("group:hidden-workspaces", "Hidden workspaces", "box"));
        for (const dir of hiddenList) {
          out.push({
            key: `hidden-ws:${dirKey(dir)}`,
            create: () => {
              const row = el("div", "ag-hidden-ws");
              row.dataset.tooltip = dir;
              const acts = el("div", "ag-hidden-ws-acts");
              acts.append(
                button("Show", "ag-btn small", () => setWorkspaceHidden(dir, false), "Back in the thread list and the workspace menus"),
                button(icon("more"), "ag-icon-btn small", (event) => workspaceMenu(event.currentTarget, dir), "Workspace actions")
              );
              row.append(el("span", "ag-hidden-ws-name", R.basename(dir) || dir), el("span", "ag-hidden-ws-count"), acts);
              return row;
            },
            update: (row) => {
              const n = workspaceThreads(dir).length;
              const count = row.querySelector(".ag-hidden-ws-count");
              const text = n === 1 ? "1 thread" : `${n} threads`;
              if (count.textContent !== text) count.textContent = text;
            },
          });
        }
      }
      const open = S.threads.get(currentId);
      const keepId = !q && open && nestsUnder(open) ? open.helperOf : currentId;
      const helperRows = (parent, target) => {
        const all = q ? [] : helpersOf(parent.id).filter((h) => h.archived === parent.archived);
        if (!all.length) return;
        // Working ones and the open one always show; of the rest, the latest two until asked for more.
        const must = (h) => h.status !== "idle" || h.id === currentId;
        const latest = all.filter((h) => !must(h)).slice(-2);
        const keep = helpersShown.has(parent.id) ? all : all.filter((h) => must(h) || latest.includes(h));
        const items = keep.map((h) => row(h, helperName(h)));
        const hidden = all.length - keep.length;
        if (hidden || (helpersShown.has(parent.id) && all.length > 2)) {
          const parentId = parent.id;
          items.push(moreItem("more", [hidden ? `Show ${hidden} earlier ${hidden === 1 ? "helper" : "helpers"}` : "Show fewer helpers"], () => {
            // Shown in full: show fewer. Else some are hidden: show them all.
            if (helpersShown.has(parentId)) helpersShown.delete(parentId);
            else helpersShown.add(parentId);
            ctx.fill();
          }));
        }
        target.push(keyedBox(`helpers:${parent.id}`, "ag-row-helpers", items));
      };
      const empty = (text) => ({
        key: "empty",
        create: () => el("div", "ag-list-empty"),
        update: (node) => {
          if (node.textContent !== text) node.textContent = text;
        },
      });
      if (!threads.length) {
        if (hiddenList.length) return;
        out.push(
          empty(
            S.filter === "here"
              ? "No threads for this page yet. Threads for its folder, its workspace and global threads show here too."
              : S.filter === "workspaces"
                ? "No threads belonging to a workspace yet."
                : "No threads"
          )
        );
        return;
      }
      // Grouping would put weaker hits from one workspace above stronger hits from another.
      if (q) {
        for (const t of threads) out.push(row(t));
        return;
      }
      // Recent: every thread in one list by activity, no groups (#1096).
      if (S.filter === "recent") {
        const { visible, hidden } = windowGroup(threads, { extra: S.groupExtra.get("recent") || 0, now: Date.now(), currentId: keepId, searching: false, hidePage: S.hidePageThreads });
        const items = [];
        for (const t of visible) {
          items.push(row(t));
          helperRows(t, items);
        }
        if (hidden) {
          items.push(moreItem("more:recent", [visible.length ? "Show 10 more" : "Show older threads", hidden === 1 ? "1 hidden" : `${hidden} hidden`], () => {
            S.groupExtra.set("recent", (S.groupExtra.get("recent") || 0) + LIST_PAGE);
            ctx.fill();
          }));
        }
        if (items.length) out.push(keyedBox("group-body:recent", "ag-list-group-body", items));
        else out.push(empty(S.hidePageThreads ? "No recent threads. Worker and older threads are hidden." : "No recent threads. Older threads are hidden."));
        return;
      }
      const order = [];
      const groups = new Map();
      for (const t of threads) {
        const key = groupKey(t);
        if (!groups.has(key)) {
          groups.set(key, []);
          order.push(key);
        }
        groups.get(key).push(t);
      }
      const rank = groupOrder(groups);
      const ranks = new Map(order.map((key, i) => [key, rank(key) * 1e6 + i]));
      order.sort((a, b) => ranks.get(a) - ranks.get(b));
      const now = Date.now();
      let shown = 0;
      for (const key of order) {
        const members = groups.get(key);
        const { visible, hidden } = windowGroup(members, {
          extra: S.groupExtra.get(key) || 0,
          now,
          currentId: keepId,
          searching: Boolean(q),
          hidePage: S.hidePageThreads,
        });
        // Keep older-only groups reachable through their Show more button.
        if (!visible.length && !hidden) continue;
        shown++;
        const first = visible[0] || members[0];
        // A search shows what it found, whatever is folded.
        const folded = !q && S.collapsedGroups.has(key);
        // The folder a workspace group stands for: every group of the Workspaces list, and app scope None elsewhere.
        const dir = S.filter === "workspaces" ? workspaceDir(first) : key.startsWith("ws:") ? activeTab()?.workspace : first.scope.kind === "workspace" ? first.scope.ref : null;
        out.push(groupHead(key, groupTitle(first), { folded, count: members.length, dir, canAdd: S.filter !== "archived" && key !== "deleted", ctx }));
        if (folded) continue;
        const items = [];
        for (const t of visible) {
          items.push(row(t));
          helperRows(t, items);
        }
        if (hidden) {
          items.push(moreItem(`more:${key}`, [visible.length ? "Show 10 more" : "Show older threads", hidden === 1 ? "1 hidden" : `${hidden} hidden`], () => {
            S.groupExtra.set(key, (S.groupExtra.get(key) || 0) + LIST_PAGE);
            ctx.fill();
          }));
        }
        out.push(keyedBox(`group-body:${key}`, "ag-list-group-body", items));
      }
      if (!shown) {
        out.push(
          empty(
            S.hidePageThreads
              ? "No recent threads. Worker and older threads are hidden."
              : "No recent threads. Older threads are hidden."
          )
        );
      }
    };
    fill();
    search.onfocus = () => container.classList.remove("ag-list-kb");
    if (hadFocus) {
      // A re-render while typing keeps the highlight shown or hidden.
      const kb = container.classList.contains("ag-list-kb");
      search.focus();
      container.classList.toggle("ag-list-kb", kb);
      search.setSelectionRange(caret[0], caret[1]);
    }
  }

  /*
   * Thread list items for window.scribeKeyedList (#929): { key, create, update }. create builds what never changes
   * for the key, update sets the rest.
   */

  /** An element whose children are a keyed list of their own. */
  function keyedBox(key, cls, items) {
    return { key, create: () => el("div", cls), update: (box) => window.scribeKeyedList(box, items) };
  }

  /** A fixed section heading: Recent, Out of usage, Hidden workspaces. */
  function listHeading(key, text, iconName) {
    return {
      key,
      create: () => {
        const head = el("div", "ag-list-group");
        if (iconName) head.append(icon(iconName));
        head.append(el("span", "ag-list-group-kind", text));
        return head;
      },
    };
  }

  /** A Show more / fewer button: its first text is the label, a second one the hidden count. */
  function moreItem(key, texts, onClick) {
    return {
      key,
      create: () => button("", "ag-list-more", onClick),
      update: (more) =>
        window.scribeFill(more, JSON.stringify(texts), () => texts.map((text, i) => el("span", i ? "ag-list-more-count" : null, text))),
    };
  }

  /** A foldable group's heading: workspace, folder, page or global, with its actions. */
  function groupHead(key, gt, { folded, count, dir, canAdd, ctx }) {
    const name = gt.kind === "Global" ? "" : gt.text;
    return {
      key: `group:${key}`,
      create: () => {
        const head = el("div", "ag-list-group foldable");
        head.setAttribute("role", "button");
        head.tabIndex = 0;
        const fold = () => {
          if (S.collapsedGroups.has(key)) S.collapsedGroups.delete(key);
          else {
            S.collapsedGroups.add(key);
            S.groupExtra.delete(key);
          }
          localStorage.setItem(LS.collapsed, JSON.stringify([...S.collapsedGroups]));
          renderLists();
        };
        head.addEventListener("click", (event) => {
          if (!event.target.closest("button")) fold();
        });
        head.addEventListener("keydown", (event) => {
          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          fold();
        });
        return head;
      },
      update: (head) => {
        window.scribeClasses(head, { folded });
        window.scribeAttr(head, "aria-expanded", String(!folded));
        window.scribeAttr(head, "data-tooltip", dir || null);
        window.scribeFill(head, JSON.stringify([gt.icon, gt.kind, name, folded && count, dir, canAdd]), () => {
          const out = [icon("chevron", "ag-ico ag-chev"), icon(gt.icon), el("span", "ag-list-group-kind", gt.kind), el("span", "ag-list-group-name", name)];
          if (folded) out.push(el("span", "ag-list-group-count", String(count)));
          const acts = el("span", "ag-list-group-acts");
          if (dir) acts.append(button(icon("more"), "ag-icon-btn small ag-list-group-new", (event) => workspaceMenu(event.currentTarget, dir), "Workspace actions"));
          if (canAdd) {
            acts.append(
              button(icon("plus"), "ag-icon-btn small ag-list-group-new", () => {
                const draft = groupDraft(key);
                if (draft) ctx.onNewIn(draft.scope, draft.settings);
              }, `New thread here, with the settings of its latest thread`)
            );
          }
          if (acts.childNodes.length) out.push(acts);
          return out;
        });
      },
    };
  }

  /** The line under a thread's title: provider, model, when, page, changes and worktree branch. */
  function threadRowMeta(t) {
    const meta = el("span", "ag-row-meta");
    meta.append(providerIcon(t.provider), el("span", null, modelLabel(t.provider, t.model)), el("span", null, "·"), threadWhen(t));
    if (t.fromPage) meta.append(el("span", null, "·"), el("span", null, "page"));
    if (t.helperOf) meta.append(el("span", "ag-row-helper-tag", "· helper"));
    if (t.stats.files) meta.append(el("span", null, "·"), R.counts(t.stats.added, t.stats.removed));
    const wt = openWorktree(t);
    if (wt) {
      const branch = el("span", `ag-row-branch${wt.ahead || wt.dirty ? " pending" : ""}`);
      branch.append(icon("git"), el("span", null, wt.branch.replace(/^agent\//, "")));
      branch.dataset.tooltip = `${wt.branch}${wt.ahead || wt.dirty ? ": work not merged yet" : ""}`;
      meta.append(branch);
    }
    return meta;
  }

  /** A thread's row. label: the title to show instead of the thread's own (a helper under its thread drops the "Helper:"). */
  function threadItem(t, current, ctx, label) {
    const id = t.id;
    return {
      key: id,
      create: () => threadRowShell(id, ctx),
      update: (wrap) => updateThreadRow(wrap, t, current, label),
    };
  }

  /** What a thread's row keeps for as long as it is listed: the row button, its actions and their handlers. */
  function threadRowShell(id, ctx) {
    const row = button("", "ag-row", () => ctx.onPick(id));
    row.dataset.id = id;
    // Measure the live title: the pane can be resized.
    const titleTip = (event) => {
      const row = event.currentTarget;
      const title = row.querySelector(".ag-row-title");
      if (title && title.scrollWidth > title.clientWidth + 1) row.dataset.tooltip = title.textContent;
      else row.removeAttribute("data-tooltip");
    };
    row.addEventListener("pointerover", titleTip);
    row.addEventListener("focusin", titleTip);
    const wrap = el("div", "ag-row-wrap");
    wrap.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const t = S.threads.get(id);
      if (!t) return;
      openMenu(wrap, [
        { label: t.pinned ? "Unpin" : "Pin", run: () => api("PATCH", `/threads/${t.id}`, { pinned: !t.pinned }).catch((e) => notice(e.message)) },
        { label: t.archived ? "Unarchive" : "Archive", run: () => archiveThread(t) },
        ...(t.stats.turns ? [{ label: "Fork thread", run: () => forkThread(t, ctx.onPick) }] : []),
        ...(t.stats.files ? [{ label: "Changes in this thread", icon: "diff", run: () => openDiff({ kind: "thread", threadId: t.id }) }] : []),
        { label: "Copy thread id", detail: t.id, icon: "copy", run: () => navigator.clipboard?.writeText(t.id) },
        { separator: true },
        {
          label: "Delete thread",
          danger: true,
          run: () => deleteThread(t),
        },
      ], { width: 220 });
    });
    const acts = el("div", "ag-row-actions");
    acts.append(
      button(icon("archive"), "ag-icon-btn small ag-row-archive", (e) => {
        e.stopPropagation();
        const t = S.threads.get(id);
        if (t) archiveThread(t);
      }, "Archive"),
      button(icon("trash"), "ag-icon-btn small danger", (e) => {
        e.stopPropagation();
        const t = S.threads.get(id);
        if (t) void deleteThread(t);
      }, "Delete thread"),
    );
    wrap.append(row, acts);
    return wrap;
  }

  function updateThreadRow(wrap, t, current, label) {
    const row = wrap.firstChild;
    // Working rows glow (rowGlow), waiting and unread ones get a gradient from the right: no status column.
    const running = t.status === "running" || (t.status === "idle" && t.background);
    window.scribeClasses(wrap, { on: current });
    window.scribeClasses(row, { on: current, unread: t.unread && !t.fromPage, "s-running": running, "s-waiting": !running && t.status === "waiting" });
    const archive = wrap.querySelector(".ag-row-archive");
    const archiveTip = t.archived ? "Unarchive" : "Archive";
    window.scribeAttr(archive, "data-tooltip", archiveTip);
    window.scribeAttr(archive, "aria-label", archiveTip);
    // Draft threads are all "New thread" until sent: tell them apart by what was written.
    const name = !t.titleLocked && !t.stats.turns && t.draft?.text.trim() ? t.draft.text.trim().split("\n")[0].slice(0, 120) : label || t.title;
    const compact = compactThreads();
    const found = threadMatchSnippet(t, S.search);
    const wt = openWorktree(t);
    const sig = [
      name, compact, t.provider, modelLabel(t.provider, t.model), threadWhenText(t), threadWhenMs(t), Boolean(t.fromPage), Boolean(t.helperOf),
      t.stats.files, t.stats.added, t.stats.removed, wt && [wt.branch, Boolean(wt.ahead || wt.dirty)], found, Boolean(hasDraft(t)), Boolean(t.pinned),
    ];
    window.scribeFill(row, JSON.stringify(sig), () => {
      const out = [];
      const main = el("span", "ag-row-main");
      const title = el("span", "ag-row-title", name);
      if (compact) {
        const line = el("span", "ag-row-line");
        line.append(providerIcon(t.provider), title);
        main.append(line);
      } else main.append(title, threadRowMeta(t));
      if (found) main.append(el("span", "ag-row-found", found));
      if (hasDraft(t)) out.push(icon("pen", "ag-row-pen"));
      out.push(main);
      if (t.pinned) out.push(el("span", "ag-pin", "•"));
      // Compact rows keep the changes, at the row's end.
      if (compact && t.stats.files) {
        const changes = R.counts(t.stats.added, t.stats.removed);
        changes.classList.add("ag-row-counts");
        out.push(changes);
      }
      return out;
    });
  }

  /* ---------- sidebar pane ---------- */

  const sidebar = {
    pane: null,
    view: new ChatView("side"),
    listEl: el("div", "ag-listview"),
    listOpen: false,
    mount() {
      const pane = document.getElementById("agent-pane");
      if (!pane) return;
      this.pane = pane;
      const inner = pane.querySelector(".agent-inner");
      inner.append(this.view.root, this.listEl);
      this.listEl.hidden = true;
      const resizer = pane.querySelector(".agent-resizer");
      applyWidth(Number(localStorage.getItem(LS.width)) || 420);
      resizer.addEventListener("pointerdown", (event) => {
        const startX = event.clientX, startW = pane.getBoundingClientRect().width;
        const dir = document.documentElement.dataset.agentSide === "left" ? 1 : -1;
        window.scribeDrag({ event, target: resizer, threshold: 0,
          onStart: () => document.body.classList.add("resizing-side"),
          onMove: move => { applyWidth(startW + dir * (move.clientX - startX)); },
          onDrop: () => { document.body.classList.remove("resizing-side"); localStorage.setItem(LS.width, String(Math.round(pane.getBoundingClientRect().width))); },
          onCancel: () => { document.body.classList.remove("resizing-side"); applyWidth(startW); },
        });
      });
      this.apply();
    },
    setOpen(open) {
      if (SOLO) {
        if (open && !S.dockShown) dock.setShown(true);
        return;
      }
      S.sideOpen = open;
      if (!open) resetShowMore();
      localStorage.setItem(LS.side, open ? "1" : "0");
      this.apply();
      if (open) {
        focusBack.note(document.activeElement);
        this.ensureThread();
        setTimeout(() => this.view.focus(), 50);
      } else focusBack.restore();
    },
    apply() {
      if (!this.pane) return;
      if (!S.sideOpen) this.view.audioComposer?.cancel();
      this.pane.classList.toggle("closed", !S.sideOpen);
      this.pane.toggleAttribute("inert", !S.sideOpen);
      this.pane.setAttribute("aria-hidden", S.sideOpen ? "false" : "true");
      document.getElementById("agent-toggle")?.setAttribute("aria-expanded", S.sideOpen ? "true" : "false");
      this.view.wake();
    },
    ensureThread() {
      if (this.view.threadId || this.view.draft) return;
      if (S.current && S.threads.has(S.current)) this.view.setThread(S.current);
      else this.view.startDraft(defaultScope());
    },
    toggleList() {
      this.listOpen = !this.listOpen;
      if (!this.listOpen) resetShowMore();
      this.listEl.hidden = !this.listOpen;
      this.view.scroll.hidden = this.listOpen;
      this.view.queueDock.hidden = this.listOpen;
      this.view.composer.hidden = this.listOpen;
      this.view.root.classList.toggle("listing", this.listOpen);
      this.view.renderHeader();
      this.renderList();
    },
    renderList() {
      if (!this.listOpen) return;
      renderThreadList(this.listEl, {
        recentList: "sidebar",
        currentId: this.view.threadId,
        onPick: (id) => {
          setCurrent(id);
          this.view.setThread(id);
          this.toggleList();
          this.view.focus();
        },
        onNew: (anchor) => newThreadMenu(anchor, { startDraft: (scope, settings) => this.startDraft(scope, settings) }),
        onNewIn: (scope, settings) => this.startDraft(scope, settings),
      });
    },
    startDraft(scope, settings) {
      this.view.startDraft(scope, settings);
      if (this.listOpen) this.toggleList();
    },
  };

  function applyWidth(px) {
    const width = Math.max(320, Math.min(900, px));
    document.documentElement.style.setProperty("--agent-width", `${width}px`);
  }

  function defaultScope() {
    const tab = activeTab();
    if (!tab) return { kind: "global", ref: null };
    // A page inside the space's home folder starts its chats on that whole folder (#260).
    const home = app()?.space?.()?.home;
    return home && inFolderTree(tab.folderId, home) ? { kind: "folder", ref: home } : { kind: "page", ref: tab.id };
  }

  function inFolderTree(folderId, rootId) {
    const byId = new Map((app()?.folders?.() || []).map((f) => [f.id, f]));
    for (let at = folderId ? byId.get(folderId) : null, guard = 0; at && guard < 50; at = at.parentId ? byId.get(at.parentId) : null, guard++) {
      if (at.id === rootId) return true;
    }
    return false;
  }

  /* ---------- full window ---------- */

  const full = {
    root: null,
    list: el("div", "ag-full-list"),
    view: new ChatView("full"),
    mount() {
      const root = el("div", "agent-full");
      root.hidden = true;
      const side = el("aside", "ag-full-side");
      const resizer = el("div", "ag-full-resizer");
      side.append(this.list, resizer);
      const main = el("div", "ag-full-main");
      main.append(this.view.root);
      root.append(side, main);
      document.body.append(root);
      this.root = root;
      const setWidth = (w) => root.style.setProperty("--ag-full-side", `${Math.round(Math.max(220, Math.min(w, window.innerWidth * 0.6)))}px`);
      const saved = Number(localStorage.getItem(LS.fullSide));
      if (saved) setWidth(saved);
      resizer.addEventListener("pointerdown", (event) => {
        const startX = event.clientX, startW = side.getBoundingClientRect().width;
        window.scribeDrag({ event, target: resizer, threshold: 0,
          onStart: () => document.body.classList.add("resizing-side"),
          onMove: move => { setWidth(startW + move.clientX - startX); },
          onDrop: () => { document.body.classList.remove("resizing-side"); localStorage.setItem(LS.fullSide, String(Math.round(side.getBoundingClientRect().width))); },
          onCancel: () => { document.body.classList.remove("resizing-side"); setWidth(startW); },
        });
      });
      resizer.addEventListener("dblclick", () => {
        root.style.removeProperty("--ag-full-side");
        localStorage.removeItem(LS.fullSide);
      });
      document.addEventListener(
        "click",
        (event) => {
          if (S.fullOpen && event.target.closest?.(".tabs .tab") && !event.target.closest(".tab-close")) leaveFull();
        },
        true
      );
    },
    /** snap: what ChatView.takeChat handed over. */
    open(snap) {
      S.fullOpen = true;
      this.root.hidden = false;
      document.body.classList.add("agent-full-open");
      this.view.giveChat(snap);
      this.view.wake();
      this.renderList();
      setTimeout(() => this.view.focus(), 50);
    },
    /** Use leaveFull, which moves the chat back to the layout it came from. */
    close() {
      S.fullOpen = false;
      resetShowMore();
      this.view.audioComposer?.cancel();
      this.root.hidden = true;
      document.body.classList.remove("agent-full-open");
      sidebar.view.wake();
      dock.view.wake();
    },
    renderList() {
      if (!S.fullOpen) return;
      renderThreadList(this.list, {
        recentList: "full",
        currentId: this.view.threadId,
        onPick: (id) => {
          setCurrent(id);
          this.view.setThread(id);
          this.renderList();
          this.view.focus();
        },
        onNew: (anchor) => newThreadMenu(anchor, this.view),
        onNewIn: (scope, settings) => {
          this.view.startDraft(scope, settings);
          this.renderList();
        },
      });
    },
  };

  /* ---------- floating dock ---------- */

  const dock = {
    root: null,
    view: new ChatView("dock"),
    feed: el("div", "dock-feed"),
    handle: null,
    feedLines: new Map(),
    /** When each thread's current run started, for threads whose turn list is not loaded. */
    starts: new Map(),
    /** The page_show call writing a new page in this chat: { itemId, threadId, title }. */
    pageIntent: null,
    pageHint: null,
    mount() {
      const main = document.querySelector(".workspace main");
      if (!main) return;
      const view = this.view;
      const root = el("div", "agent-dock");
      const panel = el("div", "dock-panel");
      // Output: the conversation when expanded, the live step feed when collapsed.
      const out = el("div", "dock-out");
      const history = el("div", "dock-history");
      history.append(view.scroll, view.queueDock);
      out.append(history, this.feed, el("span", "dock-sweep"));
      this.orb = button("", "dock-orb", (event) => view.modelMenu(event.currentTarget));
      const input = el("div", "dock-input");
      this.orbFx = window.scribeOrb?.create(this.orb, input);
      flyout.bind(this.orb, "orb");
      input.append(this.orb, view.composer, view.sendSlot);
      this.status = el("span", "dock-status");
      this.titleBtn = button("", "dock-title", (event) => this.threadMenu(event.currentTarget), "Switch thread", false);
      this.scopeBtn = button("", "dock-scope", (event) => view.scopeMenu(event.currentTarget), SCOPE_CHIP_TITLE);
      const topLeft = el("div", "dock-top-tab dock-top-left");
      topLeft.append(this.status, this.titleBtn);
      const topRight = el("div", "dock-top-tab dock-top-right");
      topRight.append(
        this.scopeBtn,
        el("span", "dock-top-sep"),
        button(icon("list"), "ag-icon-btn small dock-toggle", () => this.setExpanded(!S.dockExpanded), "Show conversation (Ctrl+↑)"),
        button(icon("fullscreen"), "ag-icon-btn small", () => enterFull("dock"), "Full chat"),
        button(icon("expand"), "ag-icon-btn small", () => {
          const id = this.view.threadId;
          if (SOLO) {
            if (id) {
              window.scribePopout.request({ type: "open-thread", id });
              window.scribePopout.focusMain();
            }
            return;
          }
          closeMenu();
          const snap = this.view.takeChat();
          if (S.fullOpen) leaveFull("side");
          sidebar.view.closeHelper();
          sidebar.view.giveChat(snap);
          if (id) setCurrent(id);
          if (sidebar.listOpen) sidebar.toggleList();
          sidebar.setOpen(true);
        }, "Open in the sidebar"),
        button(icon("close"), "ag-icon-btn small dock-close", () => this.setShown(false), "Hide (Esc)", false)
      );
      const top = el("div", "dock-top");
      top.append(topLeft, topRight);
      new ResizeObserver(() => this.fitScope()).observe(top);
      const head = el("div", "dock-head");
      head.append(out, top);
      const right = el("div", "dock-bar-right");
      right.append(view.bar);
      this.changes = el("div", "dock-bar-left");
      const bar = el("div", "dock-bar");
      bar.append(this.changes, right);
      panel.append(head, input, bar);
      view.helperHost = panel;
      view.helperBackground = [head, input, bar];
      const handle = button("", "dock-handle", () => this.setShown(true), window.scribeKeymap.tip("Agent", "agent-dock"), false);
      this.handleClock = el("span", "ag-clock dock-handle-clock");
      this.handleText = el("span", "dock-handle-text");
      handle.append(icon("sparkle", "ag-ico dock-handle-ico"), el("span", "dock-dot"), this.handleClock, el("span", "dock-handle-sep"), this.handleText, el("kbd", null, "Ctrl K"));
      this.handle = handle;
      root.append(panel, handle);
      main.append(root);
      this.root = root;
      this.history = history;
      this.view.root = root;
      window.addEventListener("scribe:orb-appearance", () => this.renderSweep());
      this.view.root.addEventListener("click", (event) => onLinkClick(event));
      this.view.root.addEventListener("auxclick", (event) => onLinkClick(event));
      this.view.root.addEventListener("mousedown", preventLinkAutoscroll);
      this.feed.addEventListener("click", () => this.setExpanded(true));
      this.apply();
      document.addEventListener("pointerdown", (event) => this.collapseOutside(event.target), true);
    },
    /** Menus, tips and dialogs from this chat sit on document.body, not inside the dock. */
    owns(node) {
      if (!(node instanceof Node)) return false;
      if (this.root?.contains(node)) return true;
      const el = node.nodeType === 1 ? node : node.parentElement;
      const scrollOwner = el?.closest?.(".overlay-scrollbar")?.scrollOwner;
      if (scrollOwner) return this.owns(scrollOwner);
      return Boolean(el?.closest?.(".ag-menu, .ag-fly, .ag-fly-peek, .ag-usage-tip, .ag-modal, .ag-settings-dialog, .ag-perm-dialog, .ag-toasts, .pv, .select-menu"));
    },
    /** Collapse the conversation when the pointer leaves the dock; keep the compact composer. */
    collapseOutside(target) {
      if (!S.dockShown || !S.dockExpanded || S.fullOpen) return;
      if (modalStack.length || agentSettings.isOpen() || allowlists.isOpen() || window.scribePreview?.isOpen?.()) return;
      if (this.owns(target)) return;
      this.setExpanded(false);
    },
    apply() {
      if (!this.root) return;
      this.root.classList.toggle("shown", S.dockShown);
      if (!S.dockShown) this.view.audioComposer?.cancel();
      this.root.classList.toggle("expanded", S.dockShown && S.dockExpanded);
      this.renderHandle();
      this.view.wake();
      requestAnimationFrame(() => this.view.autosize());
    },
    setShown(shown) {
      if (CHAT) return;
      S.dockShown = shown;
      localStorage.setItem(LS.dock, shown ? "1" : "0");
      if (shown) this.syncThread();
      this.apply();
      if (shown) {
        focusBack.note(document.activeElement);
        this.bindFeed();
        setTimeout(() => this.view.focus(), 60);
      } else {
        this.view.input.blur();
        focusBack.restore();
      }
    },
    setExpanded(expanded) {
      if (!expanded) this.view.closeHelper();
      S.dockExpanded = expanded;
      if (expanded) {
        this.clearFeedLines();
        // Drawn afresh when it opens (apply wakes it), at the bottom.
        this.view.stale = true;
      }
      this.apply();
      if (!expanded) this.bindFeed();
    },
    remember(id) {
      const tab = activeTab();
      if (tab) setDockPick(tab.id, id);
      this.renderTitle();
    },
    /** Keep this conversation on a page it just opened, so syncThread does not start a draft. */
    followThread(threadId, tabId) {
      const t = S.threads.get(threadId);
      if (!t || t.archived) return;
      if (this.view.threadId === threadId || this.draftMatches(t) || !this.view.threadId) {
        setDockPick(tabId, threadId);
        if (activeTab()?.id === tabId) this.syncThread();
      }
    },
    /** The dock follows the active page: its picked thread, else its newest page thread, else a draft. A last AI reply older than two hours starts a new thread. */
    syncThread() {
      if (!this.root) return;
      const tab = activeTab();
      const id = pageDockThreadId(tab?.id || null, tab ? S.dockPicks.get(tab.id) : null, Date.now());
      if (id) {
        if (this.view.threadId !== id) this.view.setThread(id);
      } else {
        const scope = tab ? { kind: "page", ref: tab.id } : { kind: "global", ref: null };
        // Already on this page's new thread: keep it as the user set it up (mode, scope, text).
        if (this.view.threadId || !this.view.draft || this.view.draftTab !== (tab?.id || null)) this.view.startDraft(scope);
      }
      this.renderTitle();
    },
    draftMatches(thread) {
      return !this.view.threadId && this.view.draft && sameScope(this.view.draft.scope, thread.scope);
    },
    renderTitle() {
      if (!this.titleBtn) return;
      const t = this.view.thread();
      const s = this.view.settings();
      const changes = this.view.threadChangesButton();
      this.changes.replaceChildren(...(changes ? [changes] : []));
      this.titleBtn.replaceChildren(icon(t ? "sparkle" : "plus"), el("span", null, t ? t.title : "New thread"), icon("chevron", "ag-ico ag-chev-down"));
      fillScopeDisplay(this.scopeBtn, s.scope, t ? workspaceDir(t) : s.cwd);
      this.scopeBtn.dataset.tooltip = SCOPE_CHIP_TITLE;
      this.fitScope();
      this.orbFx?.setProvider(s.provider);
      this.renderSweep();
      if (this.provider !== s.provider) {
        this.provider = s.provider;
        window.dispatchEvent(new CustomEvent("scribe:dock-provider", { detail: { provider: s.provider } }));
      }
      // Hovering the orb opens the threads flyout, so it has no plain tooltip.
      this.orb.setAttribute("aria-label", `Model: ${modelLabel(s.provider, s.model)}`);
      this.renderHandle();
    },
    /** Use the provider's midtones for the running accent, omitting the brightest highlight. */
    renderSweep() {
      const colors = window.scribeOrb?.colors(this.view.settings().provider);
      if (colors) this.root.style.setProperty("--dock-sweep-palette", `${colors[1]} 30%, ${colors[2]} 70%`);
      else this.root.style.removeProperty("--dock-sweep-palette");
    },
    /** With both a Scribe scope and a workspace, show only the workspace once either name would be cut off. */
    fitScope() {
      const btn = this.scopeBtn;
      if (!btn) return;
      btn.classList.remove("tight");
      if (!btn.querySelector(".ag-scope-main")) return;
      const cut = (node) => node && node.scrollWidth > node.clientWidth + 1;
      if (cut(btn) || cut(btn.querySelector(".ag-scope-text")) || cut(btn.querySelector(".ag-scope-dir > span:last-child"))) btn.classList.add("tight");
    },
    /** When the thread's current run started: its running turn, else when the dock first saw it running. */
    runStart(t) {
      const turn = [...(S.details.get(t.id)?.turns.values() || [])].find((x) => x.status === "running");
      if (turn) return turn.startedAt;
      if (!this.starts.has(t.id)) this.starts.set(t.id, Date.now());
      return this.starts.get(t.id);
    },
    renderHandle() {
      if (!this.handle) return;
      const t = this.view.thread();
      const status = t?.status || "idle";
      if (status === "idle" && t) this.starts.delete(t.id);
      const start = t && status !== "idle" ? this.runStart(t) : null;
      for (const node of [this.handle, this.root]) {
        node?.classList.toggle("busy", status === "running");
        node?.classList.toggle("waiting", status === "waiting");
      }
      this.orbFx?.setBusy(status === "running");
      setClock(this.handleClock, status === "running" ? start : null);
      // Status dot and run time at the start of the bar.
      this.status.className = `dock-status s-${status}`;
      const sig = `${status}:${start || ""}`;
      if (this.status._sig !== sig) {
        this.status._sig = sig;
        this.status.replaceChildren(el("span", "dock-dot"));
        if (start) this.status.append(setClock(el("span", "ag-clock"), start));
      }
      if (status === "running") this.setHandleText(this.live?.text || "Working…", this.live?.key || "working");
      else if (status === "idle" && t?.scheduled && !(t.unread && !t.fromPage)) this.setHandleText(`Continues ${scheduleTime(t.scheduled.at)}`, "scheduled");
      else this.setHandleText(status === "waiting" ? "Needs your answer" : t?.unread && !t.fromPage ? "Reply ready" : "Ask the agent", status);
    },
    /** CSS transitions retarget text mid-swap, retaining the slide and blur of rapid updates. */
    setHandleText(text, key) {
      const box = this.handleText;
      const cur = box.querySelector(".dock-handle-line:not(.out)");
      if (cur && box.dataset.key === key) {
        if (cur.textContent !== text) cur.textContent = text;
        return;
      }
      box.dataset.key = key;
      const next = el("span", "dock-handle-line", text);
      const animate = cur && window.scribeMotion.enabled() && !this.feedQuiet && !S.dockShown && this.handle.classList.contains("busy");
      if (!animate) {
        box.replaceChildren(next);
        return;
      }
      next.classList.add("in");
      box.append(next);
      void next.offsetWidth;
      next.classList.remove("in");
      cur.classList.add("out");
      // Cleanup must also run when the window is hidden and transitions stall.
      setTimeout(() => cur.remove(), 560);
      const outs = box.querySelectorAll(".dock-handle-line.out");
      for (let i = 0; i < outs.length - 2; i++) outs[i].remove();
    },
    /** About 1.75 pills' worth of characters: enough streamed text to fill the pill and cut it at the ellipsis. */
    pillChars() {
      return Math.round(((this.handleText?.clientWidth || 220) / 6.5) * 1.75);
    },
    /** Streamed text waits until it fills the pill, then shows that prefix and stays put, so the pill never
        types along with the model and a swap is never disturbed by deltas. A short reply shows after a pause. */
    queueLive(key, text) {
      if (this.live?.key === key) return;
      const need = this.pillChars();
      if (text.length >= need) {
        this.setLive(key, text.slice(0, need));
        return;
      }
      this.pendingLive = { key, text };
      if (this._liveWaitKey === key) return;
      clearTimeout(this._liveWait);
      this._liveWaitKey = key;
      this._liveWait = setTimeout(() => {
        const p = this.pendingLive;
        if (p?.key === key) this.setLive(key, p.text.slice(0, need) || "Thinking…");
      }, 900);
    },
    setLive(key, text) {
      clearTimeout(this._liveWait);
      this._liveWaitKey = null;
      this.pendingLive = null;
      this.live = { key, text };
      if (this.view.thread()?.status === "running") this.renderHandle();
    },
    threadMenu(anchor) {
      const tab = activeTab();
      // A helper sits under the thread that started it, as in the thread list.
      // The sidebar's Space switch applies here too (#838).
      const spaceId = spaceFilterId();
      const threads = [...S.threads.values()].filter((t) => !t.archived && (!t.temporary || t.id === this.view.threadId) && !nestsUnder(t) && (!spaceId || t.space === spaceId || t.id === this.view.threadId)).sort((a, b) => threadRank(b) - threadRank(a));
      const pageThreads = tab ? threads.filter((t) => t.scope.kind === "page" && t.scope.ref === tab.id) : [];
      const others = threads.filter((t) => !pageThreads.includes(t));
      const items = [];
      const currentId = this.view.threadId;
      const hiddenDirs = hiddenWorkspaceKeys();
      const lead = (t) => () => providerIcon(t.provider);
      const add = (t, where) => {
        const helpers = helpersOf(t.id).filter((h) => !h.archived);
        const searchOnly = () => t.id !== currentId && !helpers.some((h) => h.id === currentId) &&
          (inHiddenWorkspace(t, hiddenDirs) || (S.dockHidePageThreads && t.fromPage && t.status !== "running" && t.status !== "waiting" && !t.pinned));
        items.push({ label: t.title, detail: `${modelLabel(t.provider, t.model)} · ${where}`, lead: lead(t), checked: t.id === currentId, searchOnly, run: () => this.pick(t.id) });
        // Working ones and the open one always show; of the rest, the latest two. A search finds them all.
        const must = (h) => h.status !== "idle" || h.id === currentId;
        const latest = helpers.filter((h) => !must(h)).slice(-2);
        for (const h of helpers) {
          items.push({ label: helperName(h), detail: `Helper · ${modelLabel(h.provider, h.model)} · ${threadWhenText(h)}`, search: t.title, lead: lead(h), sub: true, searchOnly: () => searchOnly() || (!must(h) && !latest.includes(h)), checked: h.id === currentId, run: () => this.pick(h.id) });
        }
      };
      items.push({ label: "New thread", fixed: true, icon: "plus", run: () => { if (tab) setDockPick(tab.id, null); this.view.startDraft(tab ? { kind: "page", ref: tab.id } : { kind: "global", ref: null }, {}, true); this.renderTitle(); } });
      if (pageThreads.length) items.push({ header: "This page" });
      for (const t of pageThreads) add(t, threadWhenText(t));
      if (others.length) items.push({ header: "Other threads" });
      for (const t of others) add(t, `${scopeLabel(t.scope).text} · ${threadWhenText(t)}`);
      const ordinary = [...items];
      let expiryTimer;
      let refreshRecent = () => {};
      const fillRecent = () => {
        const recent = recentOn("dock") ? recentThreads() : [];
        const entries = recent.map((t) => ({ label: t.title, detail: `${modelLabel(t.provider, t.model)} · ${scopeLabel(t.scope).text}`, lead: lead(t), checked: t.id === currentId, run: () => this.pick(t.id) }));
        items.splice(0, items.length, ordinary[0], ...(entries.length ? [{ header: "Recent" }, ...entries] : []), ...ordinary.slice(1));
        clearTimeout(expiryTimer);
        const expiry = Math.min(...recent.map((t) => recentInteractionAt(t) + RECENT_THREAD_MS));
        if (Number.isFinite(expiry)) expiryTimer = setTimeout(() => { fillRecent(); refreshRecent(); }, Math.max(1, expiry - Date.now()));
      };
      fillRecent();
      openMenu(anchor, items, { search: true, width: 320, placeholder: "Search all threads", pageSize: 10, onClose: () => clearTimeout(expiryTimer), className: `ag-thread-menu${dockCompact() ? " compact" : ""}`, tools: (refresh) => {
        refreshRecent = refresh;
        const tools = el("div", "ag-list-tools ag-menu-tools");
        // Its own Compact switch: titles and provider marks only. A search still matches the hidden details.
        const compact = listSwitch("Compact", dockCompact(), () => {
          const on = !dockCompact();
          sharedPrefs().setItem(LS.dockCompact, on ? "1" : "0");
          compact.closest(".ag-menu")?.classList.toggle("compact", on);
          return on;
        }, "Each thread shows only its title and provider");
        const recent = listSwitch("Recent", recentOn("dock"), () => {
          const on = !recentOn("dock");
          setRecentOn("dock", on);
          fillRecent();
          refresh();
          return on;
        }, RECENT_TIP);
        tools.append(showWorkersToggle(refresh, true), compact, recent);
        return tools;
      } });
    },
    pick(id) {
      this.remember(id);
      this.view.setThread(id);
      this.renderTitle();
      // The picker is a popover: closing it drops the focused search field, and focus would
      // land on the title button. Put it in the composer, as the sidebar and full window do.
      if (S.dockShown) setTimeout(() => this.view.focus(), 0);
    },
    /* Collapsed feed is bound to the composer thread: that thread's latest reply, or empty
       when none is selected. Live steps cap at 4 while it runs, then fade once it stops. */
    clearFeedLines() {
      clearTimeout(this._settle);
      for (const node of this.feed.children) node._fade?.cancel();
      this.feed.replaceChildren();
      this.feedLines.clear();
      this.feed.classList.remove("deep");
    },
    /** Drop feed lines and live-handle text so another thread cannot leak into this one. */
    resetFeed() {
      this.clearFeedLines();
      this.live = null;
      this.pendingLive = null;
      clearTimeout(this._liveWait);
      this._liveWaitKey = null;
    },
    /** Clear now and drop any in-flight paint, so a switch never keeps the previous thread's reply. */
    invalidateFeed() {
      this.resetFeed();
      this.feedPainted = null;
      this.feedSeq = (this.feedSeq || 0) + 1;
      this.renderHandle();
    },
    /**
     * Paint the collapsed feed for the thread in the composer, or clear it when there is none.
     * A generation counter drops a paint that started before a later bind (switch, show, collapse).
     */
    bindFeed(force) {
      const id = this.view.threadId || null;
      if (!force && id && this.feedPainted === id && S.dockShown && !S.dockExpanded && this.feed.childElementCount) return;
      this.invalidateFeed();
      const seq = this.feedSeq;
      if (!id || S.dockExpanded || !S.dockShown) return;
      const paint = () => {
        if (seq !== this.feedSeq || this.view.threadId !== id) return;
        this.resetFeed();
        this.paintFeed(id);
        if (S.details.has(id)) this.feedPainted = id;
        this.renderHandle();
      };
      if (S.details.has(id)) paint();
      else ensureDetail(id).then(paint);
    },
    paintFeed(id) {
      const detail = S.details.get(id);
      const t = S.threads.get(id);
      if (!detail || !t) return;
      this.feedQuiet = true;
      try {
        if (t.status === "running") {
          const turn = [...detail.turns.values()].find((x) => x.status === "running");
          if (!turn) return;
          for (const item of detail.items) {
            if (item.turnId === turn.id && !item.parentToolId) this.paintLiveItem(item);
          }
          return;
        }
        const lastText = [...detail.items].reverse().find((it) => it.kind === "text" && !it.parentToolId && String(it.text || "").trim());
        if (lastText) {
          this.line(`${lastText.turnId || lastText.id}:done`, "check", plain(lastText.text).slice(0, 220), { cls: "text done" });
          return;
        }
        const lastTurn = [...detail.turns.values()].sort((a, b) => b.seq - a.seq)[0];
        if (lastTurn?.status === "error") {
          this.line(`${lastTurn.id}:err`, "cross", lastTurn.error || "The turn failed", { cls: "error", keep: true });
        }
      } finally {
        this.feedQuiet = false;
      }
    },
    paintLiveItem(item) {
      const step = liveStep(item);
      if (!step) return;
      const pill = item.kind === "reasoning" || item.kind === "text" ? plain(item.text) : undefined;
      this.line(item.id, item.tool || item.kind, step.text, { cls: step.kind, pill });
    },
    line(key, _icon, text, { cls = "", keep = false, pill } = {}) {
      if (!this.root) return;
      const hold = keep || /\btext\b/.test(cls);
      if (!/\b(done|files|error)\b/.test(cls)) {
        if (pill !== undefined) this.queueLive(key, pill);
        else this.setLive(key, text);
      }
      // Not drawn now: the feed is out of date, so the next bind (show, collapse) repaints it (#876).
      if (S.dockExpanded || !S.dockShown) {
        this.feedPainted = null;
        return;
      }
      let line = this.feedLines.get(key);
      if (!line) {
        line = el("div", `dock-line ${cls}`);
        line.append(el("span", "dock-dot"), el("span", "dock-line-text"));
        const before = [...this.feed.children];
        this.feed.append(line);
        if (!this.feedQuiet) window.scribeMotion.enter(line);
        this.feedLines.set(key, line);
        if (!this.feedQuiet && window.scribeMotion.enabled()) {
          const lift = line.offsetHeight + 2;
          for (const node of before) if (node.isConnected) window.scribeMotion.animate(node, [{ transform: `translateY(${lift}px)` }, { transform: "none" }], { token: "slow" });
        }
      }
      line.className = `dock-line ${cls}${hold ? " keep" : ""}`;
      line.querySelector(".dock-line-text").textContent = text;
      line._fade?.cancel();
      line.classList.remove("fading");
      if (hold) {
        for (const node of [...this.feed.children]) {
          if (node === line || !node.classList.contains("keep")) continue;
          node.remove();
          for (const [k, v] of this.feedLines) if (v === node) this.feedLines.delete(k);
        }
      }
      while (this.feed.childElementCount > 4) {
        const drop = [...this.feed.children].find((n) => n !== line && !n.classList.contains("keep")) || [...this.feed.children].find((n) => n !== line);
        if (!drop) break;
        drop.remove();
        for (const [k, v] of this.feedLines) if (v === drop) this.feedLines.delete(k);
      }
      this.feed.classList.toggle("deep", this.feed.childElementCount >= 4);
    },
    settleFeed() {
      clearTimeout(this._settle);
      this._settle = setTimeout(() => {
        for (const node of [...this.feed.children]) {
          if (node.classList.contains("keep")) continue;
          node.classList.add("fading");
          node._fade?.cancel();
          const leaving = node._fade = window.scribeMotion.reveal(node, false, { translate: "none", token: "fade", fill: "both" });
          leaving.finished.then(() => {
            node.remove();
            this.feed.classList.toggle("deep", this.feed.childElementCount >= 4);
            for (const [k, v] of this.feedLines) if (v === node) this.feedLines.delete(k);
            leaving.cancel();
          }).catch(() => {});
        }
      }, 1400);
    },
    /** Tell the shell (its creating screen) which new page this chat is writing, or that it stopped. */
    setPageIntent(intent) {
      const prev = this.pageIntent;
      if (!intent && !prev) return;
      if (intent && prev && prev.itemId === intent.itemId && prev.title === intent.title) return;
      this.pageIntent = intent;
      if (intent) this.setPageHint(null);
      window.dispatchEvent(new CustomEvent("scribe:page-intent", { detail: intent }));
    },
    /** The lighter state: this chat's turn may be about to write a new page (the classifier's guess from the message). */
    setPageHint(hint) {
      if (!hint && !this.pageHint) return;
      this.pageHint = hint;
      window.dispatchEvent(new CustomEvent("scribe:page-hint", { detail: hint }));
    },
    /** A hook's page_create signal (pageIntent.ts): a hint from the user's message, or the agent's own word that a page is coming. */
    onIntent(intent) {
      if (intent.name !== "page_create" || !intent.turnId || intent.threadId !== this.view.threadId) return;
      // A classifier answer can come after its turn is over.
      if (S.details.get(intent.threadId)?.turns.get(intent.turnId)?.status !== "running") return;
      if (intent.stage === "hint") {
        if (!this.pageIntent) this.setPageHint({ threadId: intent.threadId, turnId: intent.turnId });
        return;
      }
      if (intent.stage !== "confirmed") return;
      // A page_show call already on screen knows more (its title, whether the page is new).
      if (this.pageIntent && !this.pageIntent.announced) return;
      const title = intent.title || this.pageIntent?.title || "";
      this.setPageIntent({ itemId: `intent:${intent.turnId}`, threadId: intent.threadId, turnId: intent.turnId, title, announced: true });
    },
    onItem(item) {
      const intent = this.pageIntent;
      // Followed by the call, not the thread on show: the chat moves to the new page while it is still being written.
      if (intent?.itemId === item.id || item.threadId === this.view.threadId || (intent?.announced && item.threadId === intent.threadId)) {
        const call = newPageCall(item);
        if (call) this.setPageIntent({ itemId: item.id, threadId: item.threadId, turnId: item.turnId, title: call.title || (intent?.announced ? intent.title : "") });
        else if (intent?.itemId === item.id) this.setPageIntent(null);
        // The announced page has been shown, by a call this chat never saw as a new page (its key was already there by then).
        else if (intent?.announced && item.threadId === intent.threadId && shownPageCall(item)) this.setPageIntent(null);
      }
      if (item.threadId !== this.view.threadId) return;
      if ((item.kind === "approval" || item.kind === "question" || item.kind === "plan" || item.kind === "usage_limit" || item.kind === "component" || item.kind === "browser_handoff") && item.status === "pending") {
        if (!S.dockShown) this.setShown(true);
        this.setExpanded(true);
        return;
      }
      this.paintLiveItem(item);
      this.renderHandle();
    },
    onDelta(item) {
      if (item.threadId !== this.view.threadId) return;
      this.paintLiveItem(item);
    },
    onTurn(turn) {
      if (turn.status !== "running" && turn.threadId === this.pageIntent?.threadId) this.setPageIntent(null);
      if (turn.status !== "running" && turn.threadId === this.pageHint?.threadId) this.setPageHint(null);
      if (turn.threadId !== this.view.threadId) return;
      if (turn.status !== "running") this.live = null;
      this.renderHandle();
      if (turn.status === "running") {
        clearTimeout(this._settle);
        return;
      }
      const detail = S.details.get(turn.threadId);
      const lastText = detail ? [...detail.items].reverse().find((it) => it.turnId === turn.id && it.kind === "text" && !it.parentToolId && String(it.text || "").trim()) : null;
      const files = turn.files || [];
      if (files.length) {
        const added = files.reduce((a, f) => a + f.added, 0);
        const removed = files.reduce((a, f) => a + f.removed, 0);
        this.line(`${turn.id}:files`, "diff", `${files.length} file${files.length === 1 ? "" : "s"} changed  +${added} −${removed}`, { cls: "files", keep: !lastText });
      }
      if (lastText) {
        this.feedLines.get(lastText.id)?.remove();
        this.feedLines.delete(lastText.id);
        this.line(`${turn.id}:done`, "check", plain(lastText.text).slice(0, 220), { cls: "text done" });
      } else if (turn.status === "error") this.line(`${turn.id}:err`, "cross", turn.error || "The turn failed", { cls: "error", keep: true });
      this.settleFeed();
    },
  };

  // The dock's view renders its transcript into the history panel and its composer at the bottom.
  dock.view.renderHeader = () => dock.renderTitle();

  /* ---------- chrome badge ---------- */

  let lastAsks = "";

  function renderBadge() {
    const btn = document.getElementById("agent-toggle");
    if (!btn) return;
    const threads = activeThreads();
    const waiting = threads.some((t) => t.status === "waiting");
    const running = threads.filter((t) => t.status === "running").length;
    const unread = threads.filter((t) => t.unread && !t.archived && !t.fromPage).length;
    btn.classList.toggle("busy", running > 0);
    window.scribeAurora?.setBusy(running > 0);
    window.scribeChromeFx?.setBusy(running > 0);
    btn.classList.toggle("waiting", waiting);
    const badge = document.getElementById("agent-badge");
    if (badge) {
      badge.hidden = !(waiting || unread);
      badge.textContent = waiting ? "!" : unread ? String(unread) : "";
      badge.classList.toggle("warn", waiting);
    }
    dock.renderHandle();
    for (const rowEl of document.querySelectorAll(".tab[data-id], .lib-page[data-id]")) {
      // The tab strip and the Library write the same attribute when they draw a row (#430).
      window.scribeAttr(rowEl, "data-agent", pageStatus(rowEl.dataset.id) || null);
    }
    const asks = threads
      .filter((t) => t.status === "waiting")
      .map((t) => `${t.id}:${t.asking?.itemId || ""}`)
      .join(",");
    if (asks !== lastAsks) {
      lastAsks = asks;
      window.dispatchEvent(new Event("scribe:agent-status"));
    }
    window.dispatchEvent(new Event("scribe:agent-threads"));
    flyout.render();
    toasts.update();
  }

  /**
   * "waiting" or "running" when a thread for this page is at work, for the tab strip and Library.
   * A page another thread is asking with (page_ask) also shows as waiting.
   */
  function pageStatus(tabId) {
    let status = null;
    for (const t of S.threads.values()) {
      if (t.status === "waiting" && t.asking?.page?.id === tabId) return "waiting";
      if (t.scope.kind !== "page" || t.scope.ref !== tabId || t.status === "idle") continue;
      if (t.status === "waiting") return "waiting";
      status = "running";
    }
    return status;
  }

  /** How many threads (not archived) belong to this page. */
  function pageThreads(tabId) {
    let count = 0;
    for (const t of S.threads.values()) {
      if (!t.archived && !t.temporary && t.scope.kind === "page" && t.scope.ref === tabId) count += 1;
    }
    return count;
  }

  /**
   * The strip's name for a New page that has threads: "New - <title>" once one has sent something,
   * else "Draft - <unsent text>". Null leaves the page's own title.
   */
  function blankPageTitle(tabId) {
    let sent = null;
    let draft = null;
    for (const t of S.threads.values()) {
      if (t.archived || t.helperOf || t.scope.kind !== "page" || t.scope.ref !== tabId) continue;
      const at = t.activityAt || t.updatedAt || 0;
      if (t.stats?.turns || t.status !== "idle" || t.queued) {
        if (!sent || at > sent.at) sent = { t, at };
      } else if (t.draft?.text?.trim() && (!draft || at > draft.at)) {
        draft = { t, at };
      }
    }
    if (sent) return `New - ${sent.t.title || "New thread"}`;
    if (!draft) return null;
    const text = draft.t.draft.text.replace(/\s+/g, " ").trim();
    return `Draft - ${text.length > 40 ? `${text.slice(0, 40).trimEnd()}…` : text}`;
  }

  /** Questions, approvals and plans the user still has to answer, newest thread first, for the palette. */
  function pendingAsks() {
    const label = { approval: "Approval", question: "Question", plan: "Plan", limit: "Usage limit", browser_handoff: "Browser" };
    return [...S.threads.values()]
      .filter((t) => waitingAsk(t) && !t.archived)
      .sort((a, b) => threadRank(b) - threadRank(a))
      .map((t) => ({
        kind: "ask",
        id: `ask:${t.id}`,
        threadId: t.id,
        itemId: t.asking?.itemId || "",
        page: t.asking?.page || null,
        title: t.asking?.title || "Needs your answer",
        snippet: t.title,
        locationLabel: label[t.asking?.kind] || "Waiting",
        location: "ask",
      }));
  }

  /** Open a waiting thread in the sidebar and bring its question into view. */
  function openAsk(threadId, itemId, openForm) {
    if (!openThread(threadId)) return false;
    if (itemId) revealItem(() => (S.fullOpen ? full.view : sidebar.view).root, itemId, openForm);
    return true;
  }

  /** Scrolls to an item once its thread has rendered; openForm also opens a question's form dialog. */
  function revealItem(root, itemId, openForm) {
    let tries = 0;
    const reveal = () => {
      const node = root()?.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`);
      if (!node) {
        if (++tries < 20) setTimeout(reveal, 50);
        return;
      }
      node.scrollIntoView({ block: "center" });
      if (openForm) node.querySelector(".ag-q-open")?.click();
    };
    requestAnimationFrame(reveal);
  }

  /* ---------- activity flyout and needs-you toasts ---------- */

  const FLYOUT_RECENT_MS = 60 * 60 * 1000;
  const FLYOUT_RECENT_CAP = 5;
  const TOAST_CAP = 3;
  const FINISH_TOAST_MS = 8000;

  /** Keep in sync with src/agent/flyoutList.ts: a finished turn (not page chats) or a draft edit. */
  function flyoutRecentAt(t) {
    const hasDraft = t.draft?.text?.trim() || t.draft?.context?.length;
    return Math.max(t.fromPage ? 0 : t.activityAt || 0, hasDraft ? t.draft.at || 0 : 0);
  }

  /**
   * Active (running), Waiting and Recent (finished or drafted in the last hour, unseen replies of any age, five at most).
   * Newest first in each. Keep in sync with src/agent/flyoutList.ts.
   */
  function flyoutSnapshot() {
    const now = Date.now();
    const all = activeThreads().filter((t) => !t.archived).sort((a, b) => threadRank(b) - threadRank(a));
    const unseen = (t) => Boolean(t.unread) && !t.fromPage;
    const recent = all
      .filter((t) => t.status === "idle" && !waitingAsk(t) && !t.temporary && (unseen(t) || now - flyoutRecentAt(t) < FLYOUT_RECENT_MS))
      .sort((a, b) => Number(unseen(b)) - Number(unseen(a)) || flyoutRecentAt(b) - flyoutRecentAt(a))
      .slice(0, FLYOUT_RECENT_CAP);
    return {
      active: all.filter((t) => t.status === "running"),
      // A parent counts while its helper waits: activeThreads() gives it the helper's status, not its ask.
      waiting: all.filter((t) => t.status === "waiting" || waitingAsk(t)),
      recent,
    };
  }

  /** The thread is open in the dock, the sidebar or the full window. */
  function threadOnScreen(id) {
    return (S.dockShown && dock.view.threadId === id) || (S.sideOpen && sidebar.view.threadId === id) || (S.fullOpen && full.view.threadId === id);
  }

  /**
   * What the thread waits on the user for. A usage limit card (#78) asks while the thread is idle,
   * so it counts here even though the thread's status is not "waiting".
   */
  function waitingAsk(t) {
    if (!t.asking) return null;
    return t.status === "waiting" || (t.asking.kind === "limit" && t.status === "idle") ? t.asking : null;
  }

  /** A scheduled time: the time today, "Tomorrow 18:30", or the date and time. */
  function scheduleTime(ms) {
    const d = new Date(ms);
    const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const day = new Date();
    if (d.toDateString() === day.toDateString()) return `at ${time}`;
    day.setDate(day.getDate() + 1);
    if (d.toDateString() === day.toDateString()) return `tomorrow at ${time}`;
    const date = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() === day.getFullYear() ? {} : { year: "numeric" }) });
    return `${date}, ${time}`;
  }

  /** Continue after reset / Dismiss for a usage limit card, in the transcript, a toast or the flyout. */
  function limitButtons(threadId, itemId, status, onDone, switchTo = null) {
    const box = el("span", "ag-act-btns");
    const answer = (go, account) => async (event) => {
      event.stopPropagation();
      for (const b of box.querySelectorAll("button")) b.disabled = true;
      try {
        await api("POST", `/threads/${encodeURIComponent(threadId)}/limits/${encodeURIComponent(itemId)}`, { continue: go, ...(account ? { account } : {}) });
        onDone?.();
      } catch (err) {
        notice(err.message);
        for (const b of box.querySelectorAll("button")) b.disabled = false;
      }
    };
    // Claude with several accounts (#452): another one has room now; the chat moves to it.
    if (status === "pending" && switchTo) box.append(button(`Continue on ${switchTo.label}`, "ag-btn tiny primary", answer(true, switchTo.account)));
    if (status === "pending") box.append(button("Continue after reset", `ag-btn tiny${switchTo ? "" : " primary"}`, answer(true), "Sends the chat on once usage is available again"));
    box.append(button(status === "queued" ? "Cancel" : "Dismiss", "ag-btn tiny", answer(false)));
    return box;
  }

  /** Allow / Deny for a waiting approval, through the same route as the transcript card. */
  function approvalButtons(t, onDone) {
    const ask = t.asking;
    const options = ask?.kind === "approval" ? ask.options || [] : [];
    const allow = options.find((o) => o.kind === "allow_once") || options.find((o) => o.kind.startsWith("allow"));
    const deny = options.find((o) => o.kind === "reject_once") || options.find((o) => o.kind.startsWith("reject"));
    const box = el("span", "ag-act-btns");
    if (!allow || !deny) return box;
    for (const [opt, label, cls] of [[allow, "Allow", " primary"], [deny, "Deny", " danger"]]) {
      box.append(
        button(label, `ag-btn tiny${cls}`, async (event) => {
          event.stopPropagation();
          for (const b of box.querySelectorAll("button")) b.disabled = true;
          try {
            await api("POST", `/approvals/${encodeURIComponent(ask.itemId)}`, { optionId: opt.id });
            onDone?.();
          } catch (err) {
            notice(err.message);
            for (const b of box.querySelectorAll("button")) b.disabled = false;
          }
        }, opt.label)
      );
    }
    return box;
  }

  /** One line on what the thread is doing, for flyout rows. */
  function activityLine(t) {
    if (waitingAsk(t)?.kind === "limit") return `Usage limit hit · resets ${R.finishTime(t.asking.resetsAt)}`;
    if (t.status === "waiting") {
      const kind = { approval: "Approve", question: "Question", plan: "Plan" }[t.asking?.kind] || "Waiting";
      return t.asking ? `${kind}: ${t.asking.title}` : "Needs your answer";
    }
    if (t.status === "idle") {
      if (t.unread) return "Reply ready";
      const draft = t.draft?.text?.trim();
      if (draft || t.draft?.context?.length) return draft ? `Draft: ${draft.split("\n")[0]}` : "Draft";
      return "Finished";
    }
    return t.activity?.line || "Working…";
  }

  /**
   * Hover the island orb or the top-bar agent button: Active, Waiting and Recent threads,
   * each section shown only when it has threads.
   * Right-click opens the same list at once, without the hover delay.
   * The anchor, the panel and its peek are one hover group, so the pointer can move onto the list.
   */
  const flyout = {
    node: null,
    peek: null,
    anchor: null,
    from: null,
    showTimer: 0,
    hideTimer: 0,
    peekTimer: 0,
    peekId: null,
    bind(anchor, from) {
      const showNow = () => {
        clearTimeout(this.hideTimer);
        clearTimeout(this.showTimer);
        if (this.node && this.anchor === anchor) return;
        this.open(anchor, from);
      };
      anchor.addEventListener("pointerenter", (event) => {
        if (event.pointerType !== "mouse" || event.buttons) return;
        clearTimeout(this.hideTimer);
        if (this.node && this.anchor === anchor) return;
        clearTimeout(this.showTimer);
        this.showTimer = setTimeout(() => this.open(anchor, from), 180);
      });
      anchor.addEventListener("pointerleave", () => {
        clearTimeout(this.showTimer);
        this.hideSoon();
      });
      // A left click keeps its own job (model menu, sidebar). Right-click opens the list at once.
      anchor.addEventListener("pointerdown", (event) => {
        if (event.button === 2) {
          showNow();
          return;
        }
        if (event.button !== 0) return;
        clearTimeout(this.showTimer);
        this.close();
      });
      anchor.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        showNow();
      });
    },
    hold(node) {
      node.addEventListener("pointerenter", () => clearTimeout(this.hideTimer));
      node.addEventListener("pointerleave", () => this.hideSoon());
    },
    hideSoon() {
      clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => this.close(), 200);
    },
    open(anchor, from) {
      if (openMenuEl || !anchor.isConnected || anchor.offsetParent === null) return;
      this.close();
      this.anchor = anchor;
      this.from = from;
      // Keep the plain tip out of the flyout. The orb has none: leave it that way.
      if (anchor.dataset.tooltip !== undefined) {
        anchor.dataset.flyTitle = anchor.dataset.tooltip;
        anchor.removeAttribute("data-tooltip");
      }
      hideHoverTip();
      this.node = el("div", `ag-fly from-${from}`);
      this.hold(this.node);
      document.body.append(this.node);
      this.render();
    },
    close() {
      clearTimeout(this.hideTimer);
      clearTimeout(this.peekTimer);
      this.node?.remove();
      this.peek?.remove();
      this.node = this.peek = this.peekId = this.sig = null;
      if (this.anchor && this.anchor.dataset.flyTitle !== undefined) {
        this.anchor.dataset.tooltip = this.anchor.dataset.flyTitle;
        delete this.anchor.dataset.flyTitle;
      }
      this.anchor = null;
    },
    render() {
      if (!this.node) return;
      const sections = flyoutSnapshot();
      const groups = [
        ["Active", sections.active],
        ["Waiting", sections.waiting],
        ["Recent", sections.recent],
      ].filter(([, list]) => list.length);
      // Running threads resend every second or so; rebuild only when a row would change.
      const currentId = S.dockShown ? dock.view.threadId : null;
      const sig = JSON.stringify([currentId, groups.map(([name, list]) => [name, ...list.map((t) => [t.id, t.status, t.unread, t.title, activityLine(t), t.activity?.lastText, t.asking?.detail])])]);
      if (sig === this.sig && this.node.childElementCount) return;
      this.sig = sig;
      this.node.replaceChildren();
      if (!groups.length) this.node.append(el("div", "ag-fly-empty", "No recent threads"));
      for (const [name, list] of groups) {
        const head = el("div", "ag-fly-head");
        head.append(el("b", null, name), el("span", null, String(list.length)));
        this.node.append(head);
        for (const t of list) this.node.append(this.row(t));
      }
      this.place();
      if (this.peekId) {
        const t = S.threads.get(this.peekId);
        const rowEl = this.node.querySelector(`[data-thread="${CSS.escape(this.peekId)}"]`);
        if (t && rowEl) this.showPeek(t, rowEl);
        else this.hidePeek();
      }
    },
    row(t) {
      const current = S.dockShown && dock.view.threadId === t.id;
      // A seen reply is dim only when the thread no longer needs an answer (including usage limits).
      const seen = t.status === "idle" && !waitingAsk(t) && !t.unread;
      const row = el("div", `ag-fly-row s-${seen ? "checked" : t.status}${current ? " current" : ""}`);
      row.dataset.thread = t.id;
      if (current) row.setAttribute("aria-current", "true");
      row.tabIndex = 0;
      row.role = "button";
      const meta = el("span", "ag-fly-meta");
      meta.append(el("span", "ag-fly-title", t.title), el("span", "ag-fly-line", activityLine(t)));
      const limit = waitingAsk(t)?.kind === "limit";
      row.append(current ? icon("you", "ag-ico ag-fly-current") : el("span", limit ? "ag-dot s-waiting" : seen ? "ag-dot" : `ag-dot s-${t.status === "idle" ? "ready" : t.status}`), meta);
      if (limit) row.append(limitButtons(t.id, t.asking.itemId, "pending", null, t.asking.switchTo));
      else if (t.status === "waiting" && t.asking?.kind === "approval") row.append(approvalButtons(t));
      else if (t.status === "waiting") {
        row.append(
          button("Open", "ag-btn tiny", (event) => {
            event.stopPropagation();
            this.go(t);
          })
        );
      }
      row.addEventListener("click", () => this.go(t));
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter") this.go(t);
      });
      row.addEventListener("pointerenter", () => {
        clearTimeout(this.peekTimer);
        this.peekTimer = setTimeout(() => this.showPeek(S.threads.get(t.id) || t, row), this.peek ? 60 : 220);
      });
      return row;
    },
    /** Row click: the island orb switches the dock to it; the agent button too while the dock is up, else the sidebar. */
    go(t) {
      const inDock = this.from === "orb" || S.dockShown;
      this.close();
      openActive(t, inDock);
    },
    showPeek(t, rowEl) {
      if (!this.node) return;
      this.peekId = t.id;
      for (const r of this.node.querySelectorAll(".ag-fly-row")) r.classList.toggle("on", r === rowEl);
      const peek = el("div", "ag-fly-peek");
      if (t.activity?.lastText) peek.append(el("p", "ag-fly-peek-quote", t.activity.lastText));
      if (t.status === "waiting" && t.asking) {
        peek.append(el("p", "ag-fly-peek-title", t.asking.title));
        if (t.asking.detail) peek.append(el("pre", "ag-pre small", t.asking.detail));
      } else if (t.status === "running" && t.activity?.line) {
        peek.append(el("p", "ag-fly-peek-line", t.activity.line));
      }
      if (t.status === "waiting" && t.asking?.kind === "approval") peek.append(approvalButtons(t));
      this.peek?.remove();
      this.peek = null;
      if (!peek.childElementCount) return;
      this.hold(peek);
      this.peek = peek;
      document.body.append(peek);
      // Beside the panel, level with the row; on the other side when there is no room.
      const box = this.node.getBoundingClientRect();
      const r = rowEl.getBoundingClientRect();
      const w = Math.min(300, window.innerWidth - 16);
      peek.style.width = `${w}px`;
      let left = box.right + 8;
      if (left + w > window.innerWidth - 8) left = box.left - w - 8;
      const top = Math.min(r.top, window.innerHeight - peek.offsetHeight - 8);
      peek.style.left = `${Math.max(8, left)}px`;
      peek.style.top = `${Math.max(8, top)}px`;
    },
    hidePeek() {
      this.peek?.remove();
      this.peek = this.peekId = null;
    },
    place() {
      const rect = this.anchor.getBoundingClientRect();
      const w = Math.min(340, window.innerWidth - 16);
      this.node.style.width = `${w}px`;
      if (this.from === "orb") {
        this.node.style.left = `${Math.min(Math.max(8, rect.left - 8), window.innerWidth - w - 8)}px`;
        this.node.style.bottom = `${window.innerHeight - rect.top + 10}px`;
      } else {
        this.node.style.left = `${Math.min(Math.max(8, rect.right - w), window.innerWidth - w - 8)}px`;
        this.node.style.top = `${rect.bottom + 8}px`;
      }
    },
    /** From a toast's "+N more": at the orb while the floating chat is up, else at the agent button. */
    openAnywhere() {
      if (S.dockShown && dock.orb) this.open(dock.orb, "orb");
      else {
        const btn = document.getElementById("agent-toggle");
        if (btn) this.open(btn, "button");
      }
    },
  };

  /** Open a thread from the flyout or a toast: in the dock (expanded), else in the sidebar at its question. */
  function openActive(t, inDock) {
    const ask = waitingAsk(t);
    if (inDock) {
      showPageThread(t.id, "dock", { reveal: true });
      dock.setExpanded(true);
      if (ask?.form) revealItem(() => dock.view.root, ask.itemId, true);
    } else if (ask) openAsk(t.id, ask.itemId, ask.form);
    else openThread(t.id);
  }

  /**
   * Needs-you toasts: a thread starts waiting, or a user-level thread finishes, while it is not on
   * screen. × snoozes that request (or that finish); a new request toasts again.
   */
  const toasts = {
    box: null,
    shown: new Map(),
    snoozed: new Set(),
    seen: new Map(),
    /** Chats on other devices that wait on the user (#906), from this device's daemon. */
    remote: [],
    remoteSnoozed: new Set(),
    mount() {
      const main = document.querySelector(".workspace main");
      if (!main) return;
      this.box = el("div", "ag-toasts");
      main.append(this.box);
      this.listenRemote();
    },
    /** /api/devices/attention is answered by this device's daemon in every view, and skips the device showing. */
    listenRemote() {
      if (typeof EventSource !== "function") return;
      const source = new EventSource("/api/devices/attention");
      source.onmessage = (event) => {
        let asks;
        try {
          asks = JSON.parse(event.data).asks;
        } catch {
          return;
        }
        if (!Array.isArray(asks)) return;
        const keyed = asks.map((ask) => ({ ...ask, key: `remote:${ask.device}:${ask.thread}:${ask.kind}:${ask.text}` }));
        const live = new Set(keyed.map((ask) => ask.key));
        for (const key of this.remoteSnoozed) if (!live.has(key)) this.remoteSnoozed.delete(key);
        this.remote = keyed;
        this.render();
      };
    },
    remoteToast(ask) {
      const node = el("div", "ag-toast k-ask");
      const body = el("div", "ag-toast-body");
      const what = { approval: "wants to:", question: "asks:", plan: "has a plan:" }[ask.kind] || "needs you";
      body.append(el("b", null, `${ask.name} · ${ask.title}`), ` ${what} `, el("span", "ag-toast-what", ask.text || ""));
      if (ask.detail) body.append(el("code", "ag-toast-detail", ask.detail));
      // That device's own UI in this window, on the chat (?thread=, read at boot).
      const open = () => {
        location.href = `${ask.home ? window.scribeHost.homeOrigin() : window.scribeHost.deviceOrigin(ask.device)}/?thread=${encodeURIComponent(ask.thread)}`;
      };
      // An approval answers from here (#911), through this device's daemon and the link.
      const answers = ask.kind === "approval" && ask.request && Array.isArray(ask.options) ? ask.options : [];
      const answer = async (option, btn) => {
        btn.disabled = true;
        try {
          const response = await fetch(`/api/devices/${encodeURIComponent(ask.device)}/approvals/${encodeURIComponent(ask.request)}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ optionId: option.id }),
          });
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Not answered");
          this.remoteSnoozed.add(ask.key);
          this.render();
        } catch (err) {
          btn.disabled = false;
          notice(err.message || "Not answered");
        }
      };
      const answerButtons = answers.map((option) => {
        const btn = button(option.label, `ag-btn tiny${option.kind === "reject_once" || option.kind === "reject_always" ? "" : " primary"}`, () => answer(option, btn));
        return btn;
      });
      body.append(elWith("div", "ag-toast-actions", ...answerButtons, button("Open", "ag-btn tiny", open)));
      node.addEventListener("click", (event) => {
        if (!event.target.closest("button, a")) open();
      });
      node.append(
        el("span", "ag-dot s-waiting"),
        body,
        button(icon("close"), "ag-icon-btn small ag-toast-x", () => {
          this.remoteSnoozed.add(ask.key);
          this.render();
        }, "Dismiss for now")
      );
      return node;
    },
    update() {
      if (!this.box) return;
      const live = new Set();
      for (const t of S.threads.values()) {
        const prev = this.seen.get(t.id);
        const ask = waitingAsk(t)?.itemId || null;
        this.seen.set(t.id, { ask, finishedAt: t.finishedAt || 0 });
        if (t.archived) continue;
        // Threads seen for the first time (the list loading) do not toast.
        if (ask) {
          const key = `ask:${ask}`;
          live.add(key);
          if (prev && prev.ask !== ask && !threadOnScreen(t.id) && !this.snoozed.has(key)) this.add(key, t, "ask");
        }
        if (t.status === "idle" && t.unread && !t.fromPage && t.finishedAt) {
          const key = `fin:${t.id}:${t.finishedAt}`;
          live.add(key);
          if (prev && prev.finishedAt !== t.finishedAt && !threadOnScreen(t.id)) this.add(key, t, "finish");
        }
        // Sounds (#564) also play for a thread on screen in an unfocused window; audio-cues.js has the rules.
        if (prev && ask && prev.ask !== ask) window.scribeAudio?.threadCue(t, "ask", threadOnScreen(t.id));
        else if (prev && t.status === "idle" && t.finishedAt && prev.finishedAt !== t.finishedAt) window.scribeAudio?.threadCue(t, "finish", threadOnScreen(t.id));
      }
      for (const id of this.seen.keys()) if (!S.threads.has(id)) this.seen.delete(id);
      // Answered, opened or gone: drop its toast. A snooze ends with its request.
      for (const [key, entry] of this.shown) {
        if (!live.has(key) || threadOnScreen(entry.threadId)) this.drop(key);
      }
      for (const key of this.snoozed) if (!live.has(key)) this.snoozed.delete(key);
      if (this.signature() !== this.sig) this.render();
    },
    add(key, t, kind) {
      if (this.shown.has(key)) return;
      const entry = { key, threadId: t.id, kind, at: Date.now() };
      if (kind === "finish") entry.timer = setTimeout(() => this.remove(key), FINISH_TOAST_MS);
      this.shown.set(key, entry);
    },
    drop(key) {
      clearTimeout(this.shown.get(key)?.timer);
      this.shown.delete(key);
    },
    remove(key) {
      if (!this.shown.has(key)) return;
      this.drop(key);
      this.render();
    },
    /** What the toasts show; the thread list resends running threads often, and most resends change nothing here. */
    signature() {
      return JSON.stringify(
        [...this.shown.values()].map((e) => {
          const t = S.threads.get(e.threadId);
          return [e.key, t?.title, t?.asking?.title, t?.activity?.lastText];
        })
      );
    },
    dismiss(key) {
      if (key.startsWith("ask:")) this.snoozed.add(key);
      this.remove(key);
    },
    /** The daily stale worktrees reminder (#686): not a thread's, so kept apart from shown. */
    stale: 0,
    showStale(count) {
      this.stale = count;
      this.render();
    },
    hideStale() {
      if (!this.stale) return;
      this.stale = 0;
      this.render();
    },
    staleToast() {
      const node = el("div", "ag-toast k-stale");
      const body = elWith("div", "ag-toast-body", el("b", null, `${this.stale} stale worktree${this.stale === 1 ? "" : "s"}`), el("span", "ag-toast-text", "With changes and no turns for over 2 days."));
      const open = () => void staleWorktrees.open();
      body.append(elWith("div", "ag-toast-actions", button("Review", "ag-btn tiny", open)));
      node.addEventListener("click", (event) => {
        if (!event.target.closest("button, a")) open();
      });
      node.append(el("span", "ag-dot s-waiting"), body, button(icon("close"), "ag-icon-btn small ag-toast-x", () => this.hideStale(), "Dismiss"));
      return node;
    },
    render() {
      if (!this.box) return;
      this.sig = this.signature();
      // Waiting before finished, newest first.
      const entries = [...this.shown.values()].sort((a, b) => (a.kind === b.kind ? b.at - a.at : a.kind === "ask" ? -1 : 1));
      this.box.replaceChildren();
      if (this.stale) this.box.append(this.staleToast());
      for (const entry of entries.slice(0, TOAST_CAP)) {
        const t = S.threads.get(entry.threadId);
        if (t) this.box.append(this.toast(entry, t));
      }
      if (entries.length > TOAST_CAP) {
        this.box.append(button(`+${entries.length - TOAST_CAP} more`, "ag-toast-more", () => flyout.openAnywhere()));
      }
      const remote = this.remote.filter((ask) => !this.remoteSnoozed.has(ask.key));
      for (const ask of remote.slice(0, TOAST_CAP)) this.box.append(this.remoteToast(ask));
      if (remote.length > TOAST_CAP) this.box.append(el("span", "ag-toast-more", `+${remote.length - TOAST_CAP} more on other devices`));
    },
    toast(entry, t) {
      const node = el("div", `ag-toast k-${entry.kind}`);
      const body = el("div", "ag-toast-body");
      const title = el("b", null, t.title);
      const actions = el("div", "ag-toast-actions");
      if (entry.kind === "ask") {
        const what = { approval: "wants to:", question: "asks:", plan: "has a plan:", limit: "stopped:" }[t.asking?.kind] || "needs you";
        body.append(title, ` ${what} `, el("span", "ag-toast-what", t.asking?.title || ""));
        if (t.asking?.kind === "limit") body.append(el("span", "ag-toast-text", `Resets ${R.finishTime(t.asking.resetsAt)}`));
        if (t.asking?.detail) body.append(el("code", "ag-toast-detail", t.asking.detail));
        if (t.asking?.kind === "approval") actions.append(approvalButtons(t, () => this.remove(entry.key)));
        if (t.asking?.kind === "limit") actions.append(limitButtons(t.id, t.asking.itemId, "pending", () => this.remove(entry.key), t.asking.switchTo));
      } else {
        body.append(title, " finished");
        if (t.activity?.lastText) body.append(el("span", "ag-toast-text", t.activity.lastText));
      }
      const open = () => {
        this.remove(entry.key);
        openActive(t, S.dockShown);
      };
      actions.append(button(entry.kind === "ask" && t.asking?.form ? "Answer" : "Open", "ag-btn tiny", open));
      body.append(actions);
      // A click anywhere else on the toast does what Open does: the thread, or a question's form.
      node.addEventListener("click", (event) => {
        if (!event.target.closest("button, a, input, textarea, select")) open();
      });
      node.append(
        el("span", `ag-dot s-${entry.kind === "ask" ? "waiting" : "ready"}`),
        body,
        button(icon("close"), "ag-icon-btn small ag-toast-x", () => this.dismiss(entry.key), entry.kind === "ask" ? "Dismiss for now (it stays in the orb's list)" : "Dismiss")
      );
      return node;
    },
  };

  /* ---------- stale worktrees (#686) ---------- */

  const STALE_CHECK_MS = 3 * 60 * 60 * 1000;

  /** el with children. */
  function elWith(tag, cls, ...kids) {
    const node = el(tag, cls);
    node.append(...kids);
    return node;
  }

  const staleWorktrees = {
    timer: null,
    /** Asks the daemon about once a day per Scribe (not per window) whether to bring them up. */
    start() {
      if (this.timer) return;
      const check = () => this.check(true);
      this.timer = setInterval(check, STALE_CHECK_MS);
      setTimeout(check, 60 * 1000);
    },
    async check(remind) {
      try {
        const res = await api("GET", `/worktrees/stale${remind ? "?remind=1" : ""}`);
        if (res.remind) toasts.showStale(res.worktrees.length);
        return res.worktrees;
      } catch {
        return null;
      }
    },
    async open(preferWorkspace = null) {
      toasts.hideStale();
      const { panel, close } = modal("ag-stale");
      const list = el("div", "ag-stale-list");
      panel.append(
        elWith("div", "ag-stale-head", el("h2", "ag-modal-title", "Stale worktrees"), el("span", "ag-grow"), button(icon("close"), "ag-icon-btn", () => close(), "Close (Esc)", false)),
        el("p", "ag-modal-hint", "Worktrees with changes that have had no turns for over 2 days."),
        list
      );
      const render = async () => {
        const items = await this.check(false);
        if (!panel.isConnected) return;
        list.replaceChildren();
        if (!items) return list.append(el("p", "ag-stale-empty", "Could not load the worktrees."));
        if (!items.length) return list.append(el("p", "ag-stale-empty", "No stale worktrees."));
        const groups = new Map();
        for (const w of items) groups.set(w.home, [...(groups.get(w.home) || []), w]);
        const preferredKey = preferWorkspace ? dirKey(preferWorkspace) : null;
        const ordered = [...groups].sort(([a], [b]) => Number(dirKey(b) === preferredKey) - Number(dirKey(a) === preferredKey));
        for (const [home, rows] of ordered) {
          const group = el("section", "ag-stale-group");
          group.append(elWith("h3", "ag-stale-ws", el("span", null, home.split(/[\\/]/).filter(Boolean).pop() || home), el("span", "ag-stale-path", home)));
          for (const w of rows) {
            const state = [w.ahead ? `${w.ahead} commit${w.ahead === 1 ? "" : "s"}` : "", w.dirty ? "uncommitted changes" : ""].filter(Boolean).join(", ");
            const row = el("div", "ag-stale-row");
            const info = elWith("div", "ag-stale-info", el("b", null, w.title), el("span", "ag-stale-meta", `${w.branch} · ${state} · last used ${R.timeAgo(w.usedAt)} ago`));
            const done = async (how) => {
              if (await finishThreadWorktree(w.threadId, w, how)) void render();
            };
            const actions = elWith(
              "div",
              "ag-stale-actions",
              button("Changes", "ag-btn tiny", () => openDiff({ kind: "git", threadId: w.threadId })),
              button("Open thread", "ag-btn tiny", () => {
                close();
                openThread(w.threadId);
              }),
              button(w.base ? `Merge into ${w.base}` : "Merge", "ag-btn tiny", () => done("merge")),
              button("Delete", "ag-btn tiny danger", () => done("discard"))
            );
            if (!w.base) actions.children[2].disabled = true;
            row.append(info, actions);
            group.append(row);
          }
          list.append(group);
        }
      };
      list.append(el("p", "ag-stale-empty", "Loading…"));
      await render();
    },
  };

  function views() {
    const roots = [sidebar.view, full.view, dock.view];
    return roots.flatMap((view) => view.helperView?.root.isConnected ? [view, view.helperView] : [view]);
  }

  /** Highlights every open find bar's matches (#1097); the names are page-wide, so all views paint together. */
  function paintFind() {
    if (!window.CSS?.highlights || typeof Highlight !== "function") return;
    const all = [];
    const current = [];
    for (const view of views()) {
      const f = view.find;
      if (!f?.bar.isConnected) continue;
      f.matches.forEach((m, i) => (i === f.at ? current : all).push(m.range));
    }
    CSS.highlights.set("ag-find", new Highlight(...all));
    CSS.highlights.set("ag-find-current", new Highlight(...current));
  }

  /** The non-floating chat view holding focus, for Ctrl+F and F3. */
  function findView() {
    const active = document.activeElement;
    for (const view of views()) {
      const inner = view.helperView?.root.isConnected && view.helperView.root.contains(active) ? view.helperView : view;
      if (inner.root.contains(active) && inner.root.isConnected && !inner.floating) return inner;
    }
    return null;
  }

  function renderLists() {
    sidebar.renderList();
    full.renderList();
  }

  function renderAll(scope = "all") {
    for (const view of views()) {
      if (view.threadId && !S.threads.has(view.threadId)) {
        view.threadId = null;
      }
      if (scope === "all") view.renderAll();
      else view.renderChrome();
    }
    dock.renderTitle();
    renderLists();
    renderBadge();
  }

  /** The widest scope asked for since the last frame: "all", or "chrome" (everything but the transcripts). */
  let renderScope = null;

  /**
   * Draw the chat views and lists again on the next frame, once however many settings changes, reloads and
   * reconnects asked for it. "chrome" leaves the transcripts as they are, for changes they do not show.
   */
  function requestRender(scope = "all") {
    const queued = renderScope;
    renderScope = queued === "all" || scope === "all" ? "all" : "chrome";
    if (queued) return;
    requestAnimationFrame(() => {
      const next = renderScope;
      renderScope = null;
      renderAll(next);
    });
  }

  /* ---------- favourite models and cycling ---------- */

  /**
   * The model picker: starred models only, plus the current one; "Show all models" opens the full,
   * searchable list. pick(provider, model) runs on a choice. Chats and pages (scribe.agent.pickModel) share it.
   */
  function openModelMenu(anchor, current, pick, { all = false, onClose = null } = {}) {
    const favs = new Set(favoriteModels());
    const showAll = all || !favs.size;
    const items = [];
    // The full list: each provider or Native source has its own rail entry.
    const rail = showAll ? [] : null;
    for (const provider of PROVIDERS) {
      const status = S.config.providers.find((p) => p.id === provider);
      const models = modelsOf(provider).filter((m) => showAll || favs.has(modelKey(provider, m.id)) || (current.provider === provider && current.model === m.id));
      if (!showAll && !models.length) continue;
      const at = items.length;
      if (!models.length) {
        items.push({ header: `${PROVIDER_LABEL[provider]}${status && !status.available ? " — unavailable" : ""}`, provider });
        items.push({ label: status?.available ? "Loading models…" : status?.detail || "Not available", disabled: true });
      } else items.push(...modelMenuItems(provider, models, (m) => ({
        label: m.label,
        detail: m.id !== m.label ? m.id : m.description,
        search: `${provider} ${PROVIDER_LABEL[provider] || ""} ${m.id}`,
        checked: current.provider === provider && current.model === m.id,
        disabled: !status?.available,
        star: { on: favs.has(modelKey(provider, m.id)), toggle: (on) => setFavorite(provider, m.id, on) },
        run: () => pick(provider, m.id),
      }), status && !status.available ? " — unavailable" : ""));
      for (const item of items.slice(at)) {
        item.rail = item.nativeSource ? `${provider}:${item.nativeSource}` : provider;
        if (item.header) rail?.push({
          id: item.rail, provider, label: item.sourceName || PROVIDER_LABEL[provider], dim: !status?.available,
        });
      }
    }
    if (!showAll) {
      items.push({ separator: true }, { label: "Show all models", icon: "more", run: () => openModelMenu(anchor, current, pick, { all: true, onClose }) });
    }
    const railActive = items.find((item) => item.checked)?.rail
      || rail?.find((group) => group.provider === current.provider)?.id
      || rail?.find((group) => !group.dim)?.id;
    return openMenu(anchor, items, { search: showAll, width: 300, placeholder: "Search models · ☆ to favourite", onClose, rail, railActive });
  }

  /**
   * scribe.agent.pickModel (#732): the app's model picker over the page, below `rect` (the page's
   * element, in this window's coordinates). Resolves with the choice, or cancelled once it closes without one.
   */
  function pagePickModel(rect, current) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        resolve(result);
      };
      const box = { left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, width: rect.width, height: rect.height };
      // Not an element of this document: openMenu only measures it, and any click outside the menu closes it.
      const anchor = { className: "", isConnected: true, getBoundingClientRect: () => box, contains: () => false };
      const pick = (provider, model) => finish({ ok: true, provider, model, label: modelInfo(provider, model)?.label || model });
      // "Show all models" closes the menu and opens the full list in the same click: only a close that leaves no menu cancels.
      const onClose = () => setTimeout(() => { if (openMenuAnchor !== anchor) finish({ ok: false, error: "cancelled" }); }, 0);
      const menu = openModelMenu(anchor, current, pick, { onClose });
      if (!menu) {
        finish({ ok: false, error: "cancelled" });
        return;
      }
      // The click came from the page's frame: take focus, so the next click in the frame blurs this window and closes the menu.
      menu.tabIndex = -1;
      if (!menu.querySelector(".ag-menu-search")) menu.focus({ preventScroll: true });
    });
  }

  function modelKey(provider, id) {
    return `${provider}:${id}`;
  }

  function favoriteModels() {
    const list = prefs().favoriteModels;
    return Array.isArray(list) ? list : [];
  }

  async function setFavorite(provider, id, on) {
    const key = modelKey(provider, id);
    const list = favoriteModels().filter((k) => k !== key);
    if (on) list.push(key);
    S.config.prefs = { ...prefs(), favoriteModels: list };
    try {
      S.config.prefs = await api("PUT", "/prefs", { favoriteModels: list });
    } catch (err) {
      notice(err.message);
    }
    pageOptionsChanged();
  }

  /** The chat a cycling shortcut applies to: the one in focus, else the most prominent one open. */
  function targetView() {
    if (S.fullOpen) return full.view;
    if (S.dockShown && (focusedChat() === "dock" || !S.sideOpen)) return dock.view;
    if (S.sideOpen) return sidebar.view;
    return dock.view;
  }

  /** The pill a cycling shortcut changes in this chat, for the setting wheel: for the scope chip, just the part it cycles. */
  function wheelAnchor(view, setting) {
    if (setting !== "workspace" && setting !== "scope") return view.bar?.querySelector(`[data-wheel="${setting}"]`);
    const chip = view.variant === "dock" ? dock.scopeBtn : view.header?.querySelector(".ag-scope-chip");
    const part = chip?.querySelector(setting === "workspace" ? ".ag-scope-dir" : ".ag-scope-main");
    return part?.getClientRects().length ? part : chip;
  }

  /** Values stepped to on an open setting wheel, applied when it closes (#1017), so the bar stays put meanwhile. */
  const wheelPending = new Map();
  let wheelApplied = Promise.resolve();

  function wheelKey(view, setting) {
    return `${view.variant}:${view.threadId || "draft"}:${setting}`;
  }

  /** What a cycling shortcut steps from: the value its open wheel shows, else `current`. */
  function wheelValue(view, setting, current) {
    const pending = wheelPending.get(wheelKey(view, setting));
    return pending ? pending.value : current;
  }

  /** Before a cycling step: another setting's wheel closes and its value is applied first, as the step reads it. */
  async function settleWheel(view, setting) {
    const key = wheelKey(view, setting);
    if ([...wheelPending.keys()].some((k) => k !== key)) window.scribeSettingWheel?.close();
    await wheelApplied;
  }

  /**
   * Show a cycling step on the setting wheel over that setting's pill: the list, the index shown before
   * the step and the new one. The value is applied when the wheel closes; right away when the pill
   * isn't on screen, and then this returns false so the caller can say what changed.
   */
  async function stepWheel(view, setting, { items, from, to, render, apply, beside }) {
    const key = wheelKey(view, setting);
    const onClose = () => {
      const pending = wheelPending.get(key);
      if (!pending) return;
      wheelPending.delete(key);
      wheelApplied = wheelApplied.then(() => pending.apply(pending.value)).catch((err) => notice(err.message));
    };
    wheelPending.set(key, { value: items[to], apply });
    if (window.scribeSettingWheel?.show({ key, find: () => wheelAnchor(view, setting), items, from, to, render, onClose, beside })) return true;
    wheelPending.delete(key);
    await apply(items[to]);
    return false;
  }

  /** Latest non-favourite model per chat, kept in that chat's cycle until another replaces it. */
  const cycleExtras = new Map();

  async function cycleModel() {
    const view = targetView();
    await settleWheel(view, "model");
    const s = view.settings();
    const t = view.thread();
    // A thread with messages keeps its provider, so only that provider's favourites apply.
    const locked = Boolean(t && t.stats.turns > 0);
    const usable = (f) => providerAvailable(f.provider) && modelInfo(f.provider, f.id) && (!locked || f.provider === s.provider);
    const candidates = new Set(favoriteModels());
    const shownModel = wheelValue(view, "model", null);
    const current = shownModel ? modelKey(shownModel.provider, shownModel.id) : modelKey(s.provider, s.model);
    const chatKey = view.threadId || `draft:${view.variant}`;
    if (!shownModel && !candidates.has(current)) cycleExtras.set(chatKey, { provider: s.provider, id: s.model });
    const extra = cycleExtras.get(chatKey);
    if (extra && usable(extra)) candidates.add(modelKey(extra.provider, extra.id));
    // Use the picker's provider, model and Native source order, regardless of when stars were added.
    const list = PROVIDERS.flatMap((provider) => {
      const models = modelsOf(provider).filter((m) => candidates.has(modelKey(provider, m.id)) && usable({ provider, id: m.id }));
      return modelMenuItems(provider, models, (m) => ({ provider, id: m.id })).filter((item) => !item.header);
    });
    if (list.length < 2) {
      notice(favoriteModels().length ? "Star another model to cycle between them" : "Star models in the model picker to cycle them with Ctrl+'");
      return;
    }
    const at = list.findIndex((f) => modelKey(f.provider, f.id) === current);
    const nextAt = (at + 1) % list.length;
    const next = list[nextAt];
    const shown = await stepWheel(view, "model", {
      items: list, from: at < 0 ? nextAt - 1 : at, to: nextAt,
      render: (f) => ({ nodes: [providerIcon(f.provider), el("span", null, modelInfo(f.provider, f.id)?.label || f.id)] }),
      apply: (f) => view.updateSettings(f.provider === view.settings().provider ? { model: f.id } : { provider: f.provider, model: f.id }),
    });
    if (!shown) notice(`Model: ${modelInfo(next.provider, next.id)?.label || next.id}`);
  }

  async function cycleEffort() {
    const view = targetView();
    await settleWheel(view, "effort");
    const s = view.settings();
    const info = modelInfo(s.provider, s.model);
    if (!info?.efforts?.length) {
      notice(`${info?.label || s.model} has no reasoning levels`);
      return;
    }
    const levels = info.efforts.map((e) => e.id);
    const at = levels.indexOf(wheelValue(view, "effort", null)?.id ?? s.effort);
    const nextAt = (at + 1) % levels.length;
    const next = levels[nextAt];
    const shown = await stepWheel(view, "effort", {
      items: info.efforts, from: at < 0 ? nextAt - 1 : at, to: nextAt,
      render: (e) => ({ nodes: [icon("think"), el("span", null, e.label || e.id)] }),
      apply: (e) => view.updateSettings({ effort: e.id }),
    });
    const label = info.efforts.find((e) => e.id === next)?.label || next;
    if (!shown) notice(`Reasoning: ${label}`);
  }

  function applyButton() {
    const btn = document.getElementById("agent-toggle");
    if (btn) btn.hidden = sharedPrefs().getItem(LS.button) === "0";
  }

  /* ---------- plan usage ---------- */

  function usageLevel(utilization) {
    return utilization >= 0.9 ? "high" : utilization >= 0.75 ? "warn" : "ok";
  }

  function percent(utilization) {
    return `${Math.round(utilization * 100)}%`;
  }

  function planPct(used) {
    const p = used * 100;
    if (p < 0.1) return "<0.1%";
    if (p < 1) return `${p.toFixed(1)}%`;
    return `${Math.round(p)}%`;
  }

  function planWindowShort(w) {
    if (w.id === "five_hour") return "5h";
    if (w.id === "seven_day") return "wk";
    if (w.id === "seven_day_opus") return "wk Opus";
    if (w.id === "seven_day_sonnet") return "wk Sonnet";
    if (w.id === "seven_day_overage_included") return "wk extra";
    if (w.id === "overage") return "extra";
    if (w.id === "cursor_auto") return "auto";
    if (w.id === "cursor_api") return "api";
    if (w.id === "cursor_on_demand") return "on-demand";
    return w.label;
  }

  /** "in 2 h 10 min" / "Sat 10:00" for a window's reset time. */
  function resetText(at) {
    if (!at) return "";
    const ms = at - Date.now();
    if (ms <= 0) return "";
    if (ms < 24 * 3600 * 1000) {
      const h = Math.floor(ms / 3600000);
      const m = Math.round((ms % 3600000) / 60000);
      return `resets in ${h ? `${h} h ` : ""}${m} min`;
    }
    return `resets ${new Date(at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`;
  }

  function liveWindows(windows) {
    const now = Date.now();
    return (windows || []).map((w) => (w.resetsAt && w.resetsAt <= now ? { ...w, utilization: 0 } : w));
  }

  /** The provider whose plan windows a chat on this model uses: Codex's for Native's ChatGPT login on the same account. */
  function planProvider(provider, model) {
    if (provider !== "pi" || typeof model !== "string") return provider;
    const at = model.indexOf("/");
    return (at > 0 && S.config.nativePlans?.[model.slice(0, at)]) || provider;
  }

  function planLimits(provider, thread = null) {
    const limits = S.config.limits?.[provider];
    if (!limits) return null;
    return { ...limits, windows: provider === "codex" ? limits.windows || [] : liveWindows(limits.windows) };
  }

  function claudeSourceLabel(source) {
    const s = source || {};
    const backend = s.apiProvider === "firstParty" ? "Anthropic" : s.apiProvider || "Backend unknown";
    const auth = s.apiKeySource && s.apiKeySource !== "none" ? `API key (${s.apiKeySource})` :
      s.tokenSource && s.tokenSource !== "none" ? `Token (${s.tokenSource})` : "Auth source unknown";
    return [backend, auth, s.email, s.organization, s.subscriptionType].filter(Boolean).join(" · ");
  }

  function claudeQuotaNotes(limits) {
    const notes = [];
    if (limits.availability === "unavailable") notes.push(limits.detail || "Claude quota unavailable");
    if (Date.now() - limits.at > 5 * 60_000) notes.push("Quota snapshot is stale");
    const e = limits.extraUsage;
    if (e && (e.usedCredits !== undefined || e.monthlyLimit !== undefined)) {
      const amount = (n) => {
        if (!e.currency) return `${n} minor units (currency unavailable)`;
        try {
          const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency: e.currency });
          const digits = formatter.resolvedOptions().maximumFractionDigits;
          return formatter.format(n / 10 ** digits);
        } catch { return `${n} minor units (${e.currency})`; }
      };
      if (e.usedCredits !== undefined) notes.push(`Billing-period spend: ${amount(e.usedCredits)}${e.monthlyLimit !== undefined ? ` / ${amount(e.monthlyLimit)} cap` : ""}`);
      else notes.push(`Billing-period cap: ${amount(e.monthlyLimit)}`);
      if (e.at && Date.now() - e.at > 5 * 60_000) notes.push(`Extra-usage snapshot is stale · reported ${R.timeAgo(e.at)}`);
    }
    if (limits.overage && limits.overageAt && Date.now() - limits.overageAt <= 5 * 60_000) {
      notes.push("Last request: using subscription extra usage");
    }
    return notes;
  }

  function quotaPercent(provider, utilization) {
    return percent(utilization);
  }

  function quotaReset(provider, at) {
    return at && at <= Date.now() ? provider === "codex" ? "Reset passed · awaiting update" : "Reset passed" : resetText(at);
  }

  /** The reset text with the recent burn rate's projection, from the daemon's successive provider readings. */
  function quotaResetPace(provider, w) {
    const reset = quotaReset(provider, w.resetsAt);
    const now = Date.now();
    const pace = w.pace;
    if (!reset || !pace || !w.resetsAt || w.resetsAt <= now) return reset;
    if (pace.lasts) return `${reset} · lasts until reset at this pace`;
    if (!(pace.runsOutAt > now)) return reset;
    const at = new Date(pace.runsOutAt);
    const sameDay = at.toDateString() === new Date(now).toDateString();
    const time = at.toLocaleString(undefined, sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
    return `${reset} · runs out ${time} at this pace`;
  }

  /** A usage bar, with a tick where an even pace through the window would be now. */
  function quotaBar(w) {
    const bar = el("div", "ag-meter-bar");
    const fill = el("div", "ag-meter-fill");
    fill.style.width = `${Math.min(100, Math.round(w.utilization * 100))}%`;
    bar.append(fill);
    const d = w.pace?.durationMs;
    const elapsed = d && w.resetsAt ? 1 - (w.resetsAt - Date.now()) / d : 0;
    if (elapsed > 0 && elapsed < 1) {
      const tick = el("div", "ag-meter-even");
      tick.style.left = `${(elapsed * 100).toFixed(1)}%`;
      bar.append(tick);
    }
    return bar;
  }

  function codexQuotaNotes(limits) {
    if (limits.detail) return [limits.detail];
    const notes = [];
    if (limits.ordinaryUsageAllowed === false) notes.push("Included usage is blocked. Workers wait for Codex to confirm recovery.");
    else if (limits.ordinaryUsageAllowed == null) notes.push("Included usage permission is unavailable. Worker recovery needs confirmation from Codex.");
    for (const bucket of limits.buckets || []) {
      const c = bucket.credits;
      if (c && (c.unlimited || (c.balance != null ? Number(c.balance) > 0 : c.hasCredits))) {
        notes.push(`${bucket.label}: ${c.unlimited ? "unlimited credits" : c.balance != null ? `${c.balance} credits` : "credits available"}`);
      }
    }
    return notes;
  }

  let usageTick = 0;

  function refreshUsageUi() {
    for (const view of views()) view.renderComposerBar();
    agentSettings.renderUsage();
    pageLimitsChanged();
  }

  function soonestFutureReset(limits) {
    const now = Date.now();
    let next = null;
    for (const entry of Object.values(limits || {})) {
      for (const w of entry?.windows || []) {
        if (typeof w.resetsAt === "number" && w.resetsAt > now && (next == null || w.resetsAt < next)) next = w.resetsAt;
      }
    }
    return next;
  }

  function armUsageTick() {
    clearTimeout(usageTick);
    const next = soonestFutureReset(S.config?.limits);
    if (next == null) return;
    usageTick = setTimeout(() => {
      refreshUsageUi();
      armUsageTick();
    }, Math.min(Math.max(50, next - Date.now()), 24 * 3600 * 1000));
  }

  let hoverTipEl = null;
  let hoverTipTimer = 0;
  window.addEventListener("scribe-tooltip-show", hideHoverTip);

  function hideHoverTip() {
    clearTimeout(hoverTipTimer);
    hoverTipEl?._onHide?.();
    hoverTipEl?.remove();
    hoverTipEl = null;
  }

  /** `start`: the tip's left edge at the anchor's, for a small anchor at the start of a line; otherwise its right edges. */
  function placeHoverTip(anchor, tip, width = 280, start = false) {
    window.scribeTooltip?.hide();
    hideHoverTip();
    document.body.append(tip);
    const rect = anchor.getBoundingClientRect();
    const tw = Math.min(width, window.innerWidth - 16);
    tip.style.width = `${tw}px`;
    let top = rect.top - tip.offsetHeight - 8;
    if (top < 8) top = rect.bottom + 8;
    const left = Math.min(Math.max(8, start ? rect.left : rect.right - tw), window.innerWidth - tw - 8);
    tip.style.top = `${Math.max(8, top)}px`;
    tip.style.left = `${left}px`;
    hoverTipEl = tip;
  }

  function bindHoverTip(anchor, build, { delay = 320, start = false, width = 280 } = {}) {
    anchor.dataset.richTooltip = "";
    anchor.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "mouse") return;
      clearTimeout(hoverTipTimer);
      hoverTipTimer = setTimeout(() => {
        const node = build();
        if (node) placeHoverTip(anchor, node, width, start);
      }, delay);
    });
    anchor.addEventListener("pointerleave", () => {
      clearTimeout(hoverTipTimer);
      hoverTipTimer = setTimeout(hideHoverTip, 120);
    });
    anchor.addEventListener("pointerdown", hideHoverTip);
  }

  function worktreePendingTip(on) {
    const tip = el("div", "ag-usage-tip ag-wt-tip");
    tip.append(el("div", "ag-usage-tip-title", "Worktree"));
    tip.append(
      el(
        "div",
        "ag-usage-tip-note",
        on ? "New git worktree on a branch of its own, made on the first message. Click to turn off." : "Works in the folder. Click to use a new git worktree instead."
      )
    );
    return tip;
  }

  function worktreeTip(wt) {
    const tip = el("div", "ag-usage-tip ag-wt-tip");
    tip.append(el("div", "ag-usage-tip-title", wt.branch));
    const rows = el("dl", "ag-wt-tip-rows");
    const add = (label, value, cls) => {
      rows.append(el("dt", null, label), el("dd", cls, value));
    };
    add("From", wt.base || "No branch recorded");
    const state = [wt.ahead ? `${wt.ahead} commit${wt.ahead === 1 ? "" : "s"} ahead` : "No new commits"];
    if (wt.dirty) state.push("uncommitted changes");
    add("State", state.join(" · "));
    add("Path", wt.path, "ag-wt-tip-path");
    if (wt.links?.length) add("Linked", wt.links.join(", "));
    tip.append(rows);
    return tip;
  }

  function hideUsageTip() {
    hideHoverTip();
  }

  function usageTip(provider, thread = null) {
    const limits = planLimits(provider, thread);
    if (!limits) return null;
    const tip = el("div", "ag-usage-tip");
    tip.append(el("div", "ag-usage-tip-title", `${PROVIDER_LABEL[provider] || provider} plan usage`));
    if (provider === "claude" && limits.accounts?.length > 1) tip.append(...claudeAccountsTip(limits, thread?.claudeAccount));
    else for (const w of detailWindows(limits)) tip.append(usageTipRow(provider, w));
    if (provider === "claude") for (const note of claudeQuotaNotes(limits)) tip.append(el("div", "ag-usage-tip-note", note));
    else if (limits.overage) tip.append(el("div", "ag-usage-tip-note", "Using extra usage"));
    if (provider === "codex") for (const note of codexQuotaNotes(limits)) tip.append(el("div", "ag-usage-tip-note", note));
    return tip;
  }

  function usageTipRow(provider, w) {
    const row = el("div", `ag-usage-tip-row lvl-${usageLevel(w.utilization)}`);
    row.append(el("span", "ag-usage-tip-label", w.label), quotaBar(w), el("span", "ag-usage-tip-pct", quotaPercent(provider, w.utilization)));
    if (w.resetsAt) row.append(el("span", "ag-usage-tip-reset", quotaResetPace(provider, w)));
    return row;
  }

  /**
   * Several Claude accounts (#894): each account's own windows, no average. The chat's account (or
   * the next chat's pick) goes first, set off by a divider; up to three accounts all get bars, more
   * leave the others one line each.
   */
  function claudeAccountsTip(limits, account) {
    const accounts = limits.accounts;
    const focus = accounts.find((a) => a.id === account) ? account : accounts.find((a) => a.id === limits.nextAccount)?.id;
    const first = accounts.find((a) => a.id === focus);
    const rest = accounts.filter((a) => a !== first);
    const bars = (a) => {
      const box = el("div", "ag-usage-tip-account");
      const name = el("div", "ag-account-name", a.email || "Account");
      if (a === first) name.append(el("span", "ag-muted", focus === account ? " · this chat" : " · next chat"));
      box.append(name);
      const windows = liveWindows(a.limits?.windows).filter((w) => w.id === "five_hour" || w.id === "seven_day");
      for (const w of windows) box.append(usageTipRow("claude", w));
      if (!windows.length) box.append(el("div", "ag-usage-tip-note", "No usage reported yet"));
      return box;
    };
    const out = [];
    if (first) out.push(bars(first));
    if (accounts.length <= 3) {
      rest.forEach((a, i) => {
        const box = bars(a);
        if (i === 0 && first) box.classList.add("ag-usage-tip-divided");
        out.push(box);
      });
    } else {
      const rows = claudeAccountRows(rest, "ag-usage-tip-accounts");
      if (!first) rows.classList.add("ag-usage-tip-undivided");
      out.push(rows);
    }
    return out;
  }

  /* ----- context window ----- */

  /** Cursor's model parameter for the context window size ("272k", "1m"). */
  const CONTEXT_PARAM = "context";

  function tokenCount(n) {
    if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
  }

  /** "272k" or "1m" as tokens. */
  function sizeTokens(value) {
    const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(String(value || "").trim());
    if (!m) return 0;
    return Math.round(parseFloat(m[1]) * (m[2]?.toLowerCase() === "m" ? 1_000_000 : m[2] ? 1000 : 1));
  }

  /** Window sizes providers have reported, by provider and model, for chats that have no report of their own yet. */
  const knownWindows = new Map();

  function noteWindows(provider, turns) {
    for (const turn of turns) {
      if (turn.usage?.contextWindow) knownWindows.set(`${provider}:${turn.model}`, turn.usage.contextWindow);
    }
  }

  /** Fetch once per composer setup; never start a provider session or probe user MCP servers. */
  function contextSeed(view, s) {
    const input = { provider: s.provider, model: s.model, mode: s.mode, cwd: s.cwd, scope: s.scope, web: s.web, custom: s.custom, customMode: s.customMode, approval: s.approval };
    const threadId = view.pendingFork ? undefined : view.thread()?.id;
    const key = JSON.stringify({ ...input, threadId });
    if (view.contextSeedKey !== key) {
      view.contextSeedKey = key;
      view.contextSeedValue = null;
      void api("POST", "/context/seed", { ...input, threadId }).then((value) => {
        if (view.contextSeedKey !== key) return;
        view.contextSeedValue = value;
        view.refreshContextMeter();
      }).catch(() => {});
    }
    return view.contextSeedValue;
  }

  /** Characters an item puts in the model's context. A subagent's own items stay out of it, and shown reasoning is not what the model keeps. */
  function itemContextChars(item) {
    if (item.parentToolId) return 0;
    if (item.kind === "user") return item.dropped ? 0 : (item.text || "").length + (item.images?.length || 0) * 4000;
    if (item.kind === "text" || item.kind === "plan") return (item.text || "").length;
    if (item.kind === "tool") {
      let input = 0;
      try {
        input = item.input == null ? (item.detail || "").length : JSON.stringify(item.input).length;
      } catch {}
      return input + (item.output || "").length + (item.diff || "").length;
    }
    return 0;
  }

  /**
   * Tokens of the items the provider has not counted, at four characters a token: everything after the turn
   * that last reported its context, or after the last summary when no turn has.
   */
  function estimateContext(detail, measured) {
    if (!detail) return 0;
    let items = detail.items;
    if (measured) {
      items = items.filter((item) => {
        const turn = item.turnId ? detail.turns.get(item.turnId) : null;
        return turn ? turn.seq > measured.seq : !item.turnId;
      });
    } else {
      const cut = items.findLastIndex((item) => item.kind === "notice" && /summarized the conversation|Context compacted/.test(item.text));
      if (cut >= 0) items = items.slice(cut + 1);
    }
    let chars = 0;
    for (const item of items) chars += itemContextChars(item);
    return Math.ceil(chars / 4);
  }

  /**
   * The context of a chat: the latest turn's usage, an estimate for what came after it (or for all of it when the
   * provider reports none, as Cursor), and the size option when the model has one.
   */
  function contextInfo(view) {
    const s = view.settings();
    const t = view.thread();
    const info = modelInfo(s.provider, s.model);
    const param = info?.params?.find((p) => p.id === CONTEXT_PARAM) || null;
    const size = param ? (s.modelParams?.[CONTEXT_PARAM] ?? param.default) : null;
    const detail = t ? S.details.get(t.id) : null;
    const seed = contextSeed(view, s);
    const turns = detail ? [...detail.turns.values()].sort((a, b) => a.seq - b.seq) : [];
    if (t) noteWindows(t.provider, turns);
    const last = turns.findLast((x) => x.usage?.contextWindow || x.usage?.contextTokens);
    const usage = last?.usage || null;
    const measured = turns.findLast((x) => x.usage?.contextTokens) || null;
    const window = sizeTokens(size) || usage?.contextWindow || knownWindows.get(`${s.provider}:${s.model}`) || seed?.window || 0;
    const estimate = estimateContext(detail, measured) + (measured ? 0 : seed?.tokens || 0);
    const used = (measured?.usage.contextTokens || 0) + estimate;
    return { s, param, size, usage, used, window, estimate, measured: Boolean(measured), fraction: window ? Math.min(1, used / window) : 0 };
  }

  /** A ring that fills as the context does. Click picks the window size where the model has one; hover gives details. */
  function contextMeter(view) {
    const ctx = contextInfo(view);
    const level = usageLevel(ctx.fraction);
    const meter = button("", `ag-ctx-meter lvl-${level}${ctx.param ? "" : " fixed"}`, (event) => {
      const ctx = contextInfo(view);
      if (!ctx.param) return;
      hideUsageTip();
      const cur = ctx.size;
      openMenu(
        event.currentTarget,
        [
          { header: "Context window" },
          ...ctx.param.options.map((o) => ({
            label: o.label,
            detail: sizeTokens(o.id) > sizeTokens(ctx.param.default) ? "Uses more credits per message" : undefined,
            checked: cur === o.id,
            run: () => view.updateSettings({ modelParams: { ...(ctx.s.modelParams || {}), [CONTEXT_PARAM]: o.id } }),
          })),
        ],
        { width: 240 }
      );
    });
    meter.setAttribute("aria-label", ctx.window ? `Context ${ctx.estimate ? "about " : ""}${percent(ctx.fraction)} of ${tokenCount(ctx.window)}` : "Context");
    meter._sig = `${level}:${ctx.fraction.toFixed(3)}:${ctx.window}:${ctx.param ? ctx.size : ""}`;
    // Two circles: the track and an arc whose dash length is the share in use.
    const r = 6;
    const length = 2 * Math.PI * r;
    meter.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="${r}" class="ag-ctx-track"/>${ctx.fraction > 0 ? `<circle cx="8" cy="8" r="${r}" class="ag-ctx-fill" stroke-dasharray="${(ctx.fraction * length).toFixed(2)} ${length.toFixed(2)}" transform="rotate(-90 8 8)"/>` : ""}</svg>`;
    bindHoverTip(meter, () => contextTip(contextInfo(view)));
    return meter;
  }

  function contextTip(ctx) {
    const tip = el("div", "ag-usage-tip");
    tip.append(el("div", "ag-usage-tip-title", "Context"));
    // "~" marks a reading that is partly Scribe's own estimate.
    const about = ctx.estimate ? "~" : "";
    if (ctx.window && (ctx.used > 0 || ctx.usage?.contextTokens != null)) {
      const row = el("div", `ag-usage-tip-row lvl-${usageLevel(ctx.fraction)}`);
      const bar = el("div", "ag-meter-bar");
      const fill = el("div", "ag-meter-fill");
      fill.style.width = `${Math.round(ctx.fraction * 100)}%`;
      bar.append(fill);
      row.append(el("span", "ag-usage-tip-label", `${about}${tokenCount(ctx.used)} of ${tokenCount(ctx.window)}`), bar, el("span", "ag-usage-tip-pct", percent(ctx.fraction)));
      tip.append(row);
      if (!ctx.measured) tip.append(el("div", "ag-usage-tip-note", ctx.s.provider === "cursor" ? "Estimated from startup instructions, tools and chat text; Cursor does not report context." : "Estimated from startup instructions, tools and chat text until the next reply."));
    } else if (ctx.used > 0) {
      tip.append(el("div", "ag-usage-tip-note", `${about}${tokenCount(ctx.used)} tokens, including estimated startup instructions and tools. The window size is not known yet.`));
    } else {
      const note = !ctx.window
        ? "Shows how full the context is after the first reply."
        : ctx.s.provider === "cursor" && !ctx.usage
          ? `Window: ${tokenCount(ctx.window)}. Cursor does not report how full it is.`
          : `Window: ${tokenCount(ctx.window)}. Shows how full it is after the first reply.`;
      tip.append(el("div", "ag-usage-tip-note", note));
    }
    const u = ctx.usage;
    if (u && (u.inputTokens || u.outputTokens)) {
      const parts = [u.inputTokens ? `${tokenCount(u.inputTokens)} in` : "", u.cacheReadTokens ? `${tokenCount(u.cacheReadTokens)} cached` : "", u.outputTokens ? `${tokenCount(u.outputTokens)} out` : ""].filter(Boolean);
      tip.append(el("div", "ag-usage-tip-note", `Last turn: ${parts.join(" · ")}`));
    }
    if (ctx.param) tip.append(el("div", "ag-usage-tip-note", "Click to change the window size. A bigger window costs more credits per message."));
    return tip;
  }

  /** Detailed usage excludes Cursor's estimated combined value. */
  function detailWindows(limits) {
    return limits.windows.filter((w) => w.id !== "cursor_included");
  }

  /** Windows the full chip lists: on-demand only once used. */
  function chipWindows(limits) {
    return detailWindows(limits).filter((w) => w.id !== "cursor_on_demand" || w.utilization > 0);
  }

  /** Cursor exposes no usage bucket in our model list; infer it from the selected id or display name. */
  function cursorUsageWindow(model) {
    const info = !model || model === "default" ? modelsOf("cursor")[0] : modelInfo("cursor", model);
    const names = [info?.id || (!model || model === "default" ? "auto" : model), info?.label || ""];
    return names.some((name) => /^auto$/i.test(name.trim()) || /grok|composer/i.test(name)) ? "cursor_auto" : "cursor_api";
  }

  /** Compact chip: Cursor's selected model bucket, Claude/Codex's 5-hour, else the fullest listed window. */
  function compactWindow(limits, provider, model) {
    if (provider === "cursor") {
      const selected = limits.windows.find((w) => w.id === cursorUsageWindow(model));
      const included = limits.windows.find((w) => w.id === "cursor_included");
      if (selected || included) return selected || included;
    }
    const listed = chipWindows(limits);
    return limits.windows.find((w) => w.id === "five_hour") || limits.windows.find((w) => w.id === "codex:codex:primary") || listed.reduce((a, b) => (a.utilization >= b.utilization ? a : b), listed[0]) || null;
  }

  /* ----- pay-per-use API cost (#980) ----- */

  function localDay(at = Date.now()) {
    const d = new Date(at);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /** Today's cost of the Native API a model runs on ("deepseek/…" → spend.deepseek), or null when there is none yet today. */
  function todaysSpend(model) {
    const at = typeof model === "string" ? model.indexOf("/") : -1;
    const spend = at > 0 ? S.config.spend?.[model.slice(0, at)] : null;
    return spend && spend.day === localDay() && spend.costUsd > 0 ? spend : null;
  }

  function usdText(n) {
    return n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`;
  }

  function balanceText(a) {
    const n = Number(a.total);
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: a.currency }).format(n);
    } catch {
      return `${a.total} ${a.currency}`;
    }
  }

  function spendTip(spend) {
    const tip = el("div", "ag-usage-tip");
    tip.append(el("div", "ag-usage-tip-title", `${spend.label} cost today`));
    const amounts = spend.balance?.amounts || [];
    const row = el("div", "ag-usage-tip-row");
    row.append(el("span", "ag-usage-tip-label", amounts.length ? `${usdText(spend.costUsd)} / ${amounts.map(balanceText).join(" + ")}` : usdText(spend.costUsd)));
    tip.append(row);
    if (amounts.length) tip.append(el("div", "ag-usage-tip-note", `Today's cost / balance · balance checked ${R.timeAgo(spend.balance.at)}`));
    if (spend.balance && !spend.balance.available) tip.append(el("div", "ag-usage-tip-note", "The balance does not cover new calls"));
    return tip;
  }

  /** Native chats on a pay-per-use API: today's running cost where plan usage would be. */
  function spendChip(model, compact) {
    const spend = todaysSpend(model);
    if (!spend) return null;
    const chip = el("span", "ag-usage lvl-ok");
    chip.append(el("span", "ag-usage-w", compact ? usdText(spend.costUsd) : `today ${usdText(spend.costUsd)}`));
    chip.setAttribute("aria-label", `${spend.label} cost today ${usdText(spend.costUsd)}`);
    bindHoverTip(chip, () => spendTip(todaysSpend(model) || spend));
    return chip;
  }

  /** Plan usage on the composer: one percent in the floating chat and sidebar, or "5h 84%" windows in the full window. Nothing until the provider has reported. */
  function usageChip(provider, compact = false, model = null, thread = null) {
    const limits = planLimits(provider, thread);
    if (!limits) return provider === "pi" ? spendChip(model, compact) : null;
    if ((provider === "codex" || provider === "claude") && limits.availability !== "available") {
      const source = limits.billingSource || {};
      const backend = source.apiProvider && source.apiProvider !== "firstParty" ? source.apiProvider : source.apiKeySource && source.apiKeySource !== "none" ? "API" : source.tokenSource && source.tokenSource !== "none" ? "Token" : "Source unknown";
      const chip = button(provider === "claude" ? `${backend} · quota unavailable` : "Quota unavailable", "ag-usage", () => agentSettings.open(), "");
      chip.setAttribute("aria-label", limits.detail || `${PROVIDER_LABEL[provider]} quota unavailable`);
      bindHoverTip(chip, () => usageTip(provider, thread));
      return chip;
    }
    const listed = chipWindows(limits);
    const one = compact ? compactWindow(limits, provider, model) : null;
    if (!(compact ? one : listed.length)) return null;
    const top = one ? one.utilization : Math.max(...listed.map((w) => w.utilization));
    const chip = button("", `ag-usage lvl-${usageLevel(top)}`, () => {
      hideUsageTip();
      agentSettings.open();
    }, "");
    if (compact) {
      chip.append(el("span", `ag-usage-w lvl-${usageLevel(one.utilization)}`, quotaPercent(provider, one.utilization)));
      chip.setAttribute("aria-label", `${PROVIDER_LABEL[provider] || provider} plan usage ${quotaPercent(provider, one.utilization)} of ${one.label}`);
    } else {
      chip.setAttribute("aria-label", `${PROVIDER_LABEL[provider] || provider} plan usage`);
      for (const w of listed) chip.append(el("span", `ag-usage-w lvl-${usageLevel(w.utilization)}`, `${planWindowShort(w)} ${quotaPercent(provider, w.utilization)}`));
    }
    bindHoverTip(chip, () => usageTip(provider, thread));
    return chip;
  }

  /** Full meters for the settings dialog. */
  function usageMeters(provider) {
    const box = el("div", "ag-meters");
    const limits = planLimits(provider);
    const head = el("div", "ag-meter-head");
    head.append(el("strong", null, PROVIDER_LABEL[provider] || provider));
    if (limits) head.append(el("span", "ag-muted", ` · updated ${R.timeAgo(limits.at)}${provider !== "claude" && limits.overage ? " · using extra usage" : ""}`));
    box.append(head);
    if (!limits) {
      box.append(
        el(
          "p",
          "ag-muted ag-meter-none",
          provider === "codex" ? "Checking Codex subscription quota…" : provider === "claude" ? "Shows after the next Claude turn. After that, Scribe checks again when a usage window resets." : "Shows after the next Cursor turn, then refreshes after turns at most every 10 minutes. Uses the Cursor app's login on this PC, so the Cursor app must be installed and signed in."
        )
      );
      return box;
    }
    for (const w of detailWindows(limits)) {
      const row = el("div", `ag-meter lvl-${usageLevel(w.utilization)}`);
      row.append(el("span", "ag-meter-label", w.label), quotaBar(w), el("span", "ag-meter-pct", quotaPercent(provider, w.utilization)), el("span", "ag-meter-reset", quotaResetPace(provider, w)));
      box.append(row);
    }
    if (provider === "codex") for (const note of codexQuotaNotes(limits)) box.append(el("p", "ag-muted ag-meter-none", note));
    if (provider === "claude" && limits.accounts?.length > 1) {
      head.firstChild.after(el("span", "ag-muted", ` · ${limits.accounts.length} accounts combined`));
      box.append(claudeAccountRows(limits.accounts, "ag-usage-tip-accounts ag-meter-accounts"));
    }
    if (provider === "claude") for (const note of claudeQuotaNotes(limits)) box.append(el("p", "ag-muted ag-meter-none", note));
    return box;
  }

  /* ---------- several Claude accounts (#452) ---------- */

  async function addClaudeAccount() {
    try {
      await api("POST", "/claude/accounts");
      openClaudeAccounts();
    } catch (err) {
      notice(err.message);
    }
  }

  let claudeAccountsOpen = null;

  /** Every Claude account with its weekly use, which one new chats use, and log out. */
  function openClaudeAccounts() {
    if (claudeAccountsOpen) return claudeAccountsOpen.refresh();
    let timer = null;
    let wasAdding = false;
    const { panel, close } = modal("ag-source ag-accounts", () => {
      clearTimeout(timer);
      claudeAccountsOpen = null;
    });
    const body = el("div", "ag-accounts-body");
    const actions = el("div", "ag-modal-actions");
    const add = button("Add account", "ag-btn small", async () => {
      try {
        render(await api("POST", "/claude/accounts"));
      } catch (err) {
        notice(err.message);
      }
    });
    add.prepend(icon("plus"));
    actions.append(add, el("span", "ag-grow"), button("Close", "ag-btn small", () => close()));
    panel.append(el("h2", "ag-modal-title", "Claude accounts"), body, actions);
    // One field across the 3-second re-renders, so a code being typed or pasted stays.
    const codeField = el("input", "ag-input");
    codeField.placeholder = "Paste the code from the sign-in page";
    codeField.setAttribute("aria-label", "Claude sign-in code");
    const sendCode = button("Submit", "ag-btn small", async () => {
      if (!codeField.value.trim()) return;
      sendCode.disabled = true;
      try {
        render(await api("POST", "/claude/accounts/code", { code: codeField.value.trim() }));
        notice("Code sent. Finishing the sign-in…");
      } catch (err) {
        notice(err.message);
      } finally {
        sendCode.disabled = false;
      }
    });
    codeField.addEventListener("keydown", (event) => {
      if (event.key === "Enter") sendCode.click();
    });
    const codeRow = el("div", "setting-row");
    codeRow.append(codeField, sendCode);
    const meter = (w, short) => {
      const row = el("div", `ag-meter lvl-${usageLevel(w?.utilization || 0)}`);
      row.append(el("span", "ag-meter-label", short), w ? quotaBar(w) : el("div", "ag-meter-bar"), el("span", "ag-meter-pct", w ? quotaPercent("claude", w.utilization) : "–"));
      if (w?.resetsAt) row.append(el("span", "ag-meter-reset", quotaReset("claude", w.resetsAt)));
      return row;
    };
    const render = (data) => {
      // The accounts chats can run on: a signed-out default login is listed, not picked.
      const live = data.accounts.filter((a) => !a.signedOut);
      // A sign-in whose browser was closed never ends by itself: Add account starts it again.
      add.lastChild.textContent = data.adding ? "Sign in again" : "Add account";
      const use = button("", "ag-pill", () => {
        const pick = async (value) => {
          try {
            render(await api("PUT", "/claude/accounts/use", { use: value }));
          } catch (err) {
            notice(err.message);
          }
        };
        openMenu(use, [
          { label: "Distribute", detail: "Spread new chats over the accounts", checked: data.use === "distribute", run: () => pick("distribute") },
          ...live.map((a) => ({ label: a.email || "Account", detail: a.plan, checked: data.use === a.id, run: () => pick(a.id) })),
        ], { width: 280 });
      });
      const current = live.find((a) => a.id === data.use);
      use.append(el("span", null, current ? current.email || "Account" : "Distribute"), icon("chevron", "ag-ico ag-chev-down"));
      const useRow = el("div", "setting-row");
      useRow.append(el("span", null, "Use"), use);
      // Which account the Claude Code CLI is signed in with: the default folder trades logins with the pick.
      const own = live.find((a) => a.default);
      const cli = button("", "ag-pill", () => {
        openMenu(cli, live.map((a) => ({ label: a.email || "Account", detail: a.plan, checked: a.default, run: async () => {
          if (a.default) return;
          try {
            render(await api("PUT", "/claude/accounts/cli", { id: a.id }));
            await loadConfig();
            agentSettings.renderStatus();
            requestRender();
          } catch (err) {
            notice(err.message);
          }
        } })), { width: 280 });
      });
      cli.append(el("span", null, own?.email || "Not signed in"), icon("chevron", "ag-ico ag-chev-down"));
      const cliRow = el("div", "setting-row");
      cliRow.append(el("span", null, "Claude Code"), cli);
      const list = el("div", "ag-accounts-list");
      for (const a of data.accounts) {
        const row = el("div", "ag-account");
        const head = el("div", "ag-account-head");
        head.append(el("strong", null, a.email || "Account"));
        if (a.plan) head.append(el("span", "ag-tag", a.plan));
        if (a.default) head.append(el("span", "ag-muted", "Claude Code login"));
        head.append(el("span", "ag-grow"));
        const out = button("Log out", "ag-btn small", async () => {
          out.disabled = true;
          try {
            render(await api("DELETE", `/claude/accounts/${encodeURIComponent(a.id)}`));
            await loadConfig();
            agentSettings.renderStatus();
            requestRender();
          } catch (err) {
            notice(err.message);
            out.disabled = false;
          }
        });
        // A login that is gone (#1096): kept as a row that signs it in again; an added one can also go.
        if (a.signedOut) {
          const signIn = button("Sign in", "ag-btn small", async () => {
            signIn.disabled = true;
            try {
              render(await api("POST", "/claude/accounts", { into: a.id }));
              await loadConfig();
              agentSettings.renderStatus();
              requestRender();
            } catch (err) {
              notice(err.message);
              signIn.disabled = false;
            }
          });
          head.append(el("span", "ag-tag", "Signed out"), signIn, ...(a.default ? [] : [out]));
          row.append(head);
          list.append(row);
          continue;
        }
        if (a.default) {
          const hint = "Also logs out Claude Code on this computer.";
          out.dataset.tooltip = hint;
          out.setAttribute("aria-description", hint);
        }
        head.append(out);
        const windows = a.limits?.windows || [];
        row.append(head, meter(windows.find((w) => w.id === "seven_day"), "Weekly"), meter(windows.find((w) => w.id === "five_hour"), "5-hour"));
        list.append(row);
      }
      const typing = codeField.contains(document.activeElement);
      body.replaceChildren(useRow, ...(own && live.length > 1 ? [cliRow] : []), list);
      if (!data.url) codeField.value = "";
      if (data.adding) {
        const hint = el("div", "ag-accounts-adding");
        // Started from another device (#1087): this daemon's browser isn't the user's, so the page opens here and its code goes back.
        const say = data.url
          ? "Open the sign-in page, sign in with the account you're adding, then paste the code it shows. If that browser is signed in to another Claude account, log out there first."
          : data.remote ? "Waiting for Claude Code's sign-in link…"
          : "Finish the sign-in in your browser with the account you're adding. If the browser is signed in to another Claude account, log out there first.";
        hint.append(el("p", "ag-modal-hint", say));
        if (data.url) hint.append(button("Open page", "ag-btn small", () => window.open(data.url, "_blank", "noopener")));
        hint.append(button("Cancel", "ag-btn small", async () => {
            try {
              render(await api("POST", "/claude/accounts/cancel"));
            } catch (err) {
              notice(err.message);
            }
          }));
        body.append(hint);
        if (data.url) {
          body.append(codeRow);
          if (typing) codeField.focus();
        }
      }
      else if (data.error) body.append(el("p", "ag-modal-hint ag-accounts-error", data.error));
      clearTimeout(timer);
      if (data.adding) timer = setTimeout(refresh, 3000);
      if (wasAdding && !data.adding) {
        void loadConfig().then(() => {
          agentSettings.renderStatus();
          requestRender();
        });
      }
      wasAdding = Boolean(data.adding);
    };
    const refresh = async () => {
      try {
        if (panel.isConnected) render(await api("GET", "/claude/accounts"));
      } catch (err) {
        notice(err.message);
      }
    };
    claudeAccountsOpen = { refresh };
    void refresh();
  }

  /** Claude accounts one line each (#452): 5-hour and weekly use. */
  function claudeAccountRows(accounts, cls) {
    const box = el("div", cls);
    const pct = (a, id) => {
      const w = liveWindows(a.limits?.windows).find((x) => x.id === id);
      return w ? quotaPercent("claude", w.utilization) : "–";
    };
    box.append(el("span"), el("span", "ag-muted", "5h"), el("span", "ag-muted", "wk"));
    for (const a of accounts) box.append(el("span", "ag-account-name", a.email || "Account"), el("span", null, pct(a, "five_hour")), el("span", null, pct(a, "seven_day")));
    return box;
  }

  /* ---------- agent settings: their own dialog, opened from the chat header or the board's Settings ---------- */

  /** The keys an action has now (remappable in Settings -> Shortcuts, #1022). */
  const keysFor = (id) => window.scribeKeymap.bindings(id).map(window.scribeKeymap.show).join(" / ") || "None";
  const KEYS = () => [
    [keysFor("settings"), "General settings"],
    [keysFor("agent-settings"), "Agent settings"],
    [keysFor("agent-side"), "Sidebar chat"],
    [keysFor("agent-dock"), "Floating chat"],
    [keysFor("agent-full"), "Full window"],
    ["Ctrl+↑ / Ctrl+↓", "From a chat into the full window and back; expand, collapse, or hide the floating chat"],
    [keysFor("agent-threads"), "Threads"],
    [keysFor("agent-new"), "New thread with this chat's agent settings"],
    [keysFor("agent-model"), "Next starred model"],
    [keysFor("agent-effort"), "Next reasoning level"],
    [keysFor("agent-mode"), "Next mode"],
    [keysFor("agent-workspace"), "Next workspace, then none"],
    [keysFor("agent-scope"), "Next Scribe access (this page, its folder, global, none)"],
    ["Enter", "Send (or a new line, from Chat settings)"],
    ["Ctrl+Enter", "Always send"],
    ["Shift+Enter", "Always a new line"],
    ["Alt+Enter", "While the agent works: queue, or steer in (the other of Chat settings)"],
    ["Enter on an empty box", "Steer in, or send, the first queued message"],
    ["↑ on an empty box", "Edit the last queued message"],
    ["Esc Esc", "Stop the agent"],
  ];

  /** A short explanation in the shared hover tip. */
  function noteTip(text) {
    return el("div", "ag-usage-tip ag-note-tip", text);
  }

  const FLAG_WORD = { flag: "Flagged", ask: "Asked first", block: "Blocked" };

  /** A hook's marks on a transcript item (item.flags), as small tags. Null when it has none. */
  function hookFlags(it) {
    if (!it.flags?.length) return null;
    const wrap = el("span", "ag-flags");
    for (const flag of it.flags) {
      const tag = el("span", `ag-tag ag-flag a-${flag.action}`, flag.label);
      const tip = `${FLAG_WORD[flag.action] || "Flagged"} by a hook${flag.reason ? `: ${flag.reason}` : "."}`;
      tag.dataset.tooltip = tip;
      tag.setAttribute("aria-description", tip);
      wrap.append(tag);
    }
    return wrap;
  }

  /**
   * A section heading with a ? that shows its explanation at once, for help that isn't one setting's.
   * Help for one setting goes on its label instead (settingRow's `hint`), so neither takes room in the dialog.
   */
  function helpHeading(text, help) {
    const head = el("h3", "ag-help-head", text);
    const b = el("button", "ag-help");
    b.type = "button";
    b.textContent = "?";
    b.setAttribute("aria-label", `About ${text}`);
    b.setAttribute("aria-description", help);
    bindHoverTip(b, () => noteTip(help), { delay: 0, start: true });
    const show = () => placeHoverTip(b, noteTip(help), 280, true);
    b.addEventListener("click", show);
    b.addEventListener("focus", () => b.matches(":focus-visible") && show());
    b.addEventListener("blur", hideHoverTip);
    head.append(b);
    return head;
  }

  /** A labelled setting row with its control on the right. `hint` explains it in a hover tip on the label. */
  function settingRow(text, control, { id, hint } = {}) {
    const row = el("div", "setting-row");
    const label = el("span", null, text);
    if (hint) {
      label.classList.add("ag-hinted");
      label.setAttribute("aria-description", hint);
      bindHoverTip(label, () => noteTip(hint), { delay: 700, start: true });
    }
    if (id) {
      label.id = id;
      control.setAttribute("aria-labelledby", id);
    }
    row.append(label, control);
    return row;
  }

  function switchControl(isOn, toggle) {
    const b = el("button", "pill-toggle");
    b.type = "button";
    b.setAttribute("role", "switch");
    const sync = () => b.setAttribute("aria-checked", String(isOn()));
    b.addEventListener("click", () => {
      toggle();
      sync();
    });
    sync();
    return b;
  }

  function choiceTrack(options, current, pick) {
    const track = el("div", "button-track text-track");
    track.setAttribute("role", "group");
    const sync = () => {
      for (const b of track.children) b.setAttribute("aria-pressed", String(b.dataset.value === current()));
    };
    for (const option of options) {
      const b = button(option.label, null, () => {
        pick(option.id);
        sync();
      });
      b.dataset.value = option.id;
      track.append(b);
    }
    sync();
    return track;
  }

  /* ---------- allowlists: the providers' own allow / ask / deny rules ---------- */

  const RULE_HELP = {
    claude: "Tool name, optionally with a pattern: Bash(npm test:*), Bash(git status), Read(./src/**), Edit, WebFetch(domain:docs.rs), mcp__server__tool.",
    cursor: "Shell(git status) allows that command (prefix match), Read(**/*.md), Write(src/**), Mcp(server:tool), WebFetch(docs.rs).",
  };
  const SCOPE_LABEL = { user: "Everywhere (user)", project: "This workspace (shared)", local: "This workspace (only you)" };
  const KIND_LABEL = { allow: "Allow", ask: "Always ask", deny: "Deny" };

  const allowlists = {
    root: null,
    body: null,
    picker: null,
    cwd: null,
    mount() {
      const root = el("div", "settings ag-perm-dialog");
      root.hidden = true;
      const backdrop = el("div", "settings-backdrop");
      backdrop.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.close();
      });
      const panel = el("div", "settings-panel");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-labelledby", "ag-perm-title");
      const title = el("h2", "settings-title", "Allowlists");
      title.id = "ag-perm-title";
      this.web = el("section", "settings-section ag-web-allow");
      this.scribeCommands = el("section", "settings-section");
      this.protectedPaths = el("section", "settings-section");
      const commands = el("section", "settings-section");
      const pick = el("div", "setting-row");
      const label = el("span", null, "Workspace");
      label.id = "ag-perm-ws-label";
      this.picker = el("select");
      this.picker.setAttribute("aria-labelledby", label.id);
      this.picker.addEventListener("change", () => {
        this.cwd = this.picker.value || null;
        void this.load();
      });
      pick.append(label, this.picker);
      commands.append(
        helpHeading(
          "Commands",
          "The rules Claude Code and Cursor apply before they ask you. They live in the providers' own config files; Scribe only edits their permission lists. \"Always allow\" on an approval adds a rule here too."
        ),
        pick
      );
      this.body = el("div", "ag-perm-body");
      panel.append(title, this.web, this.scribeCommands, this.protectedPaths, commands, this.body);
      root.append(backdrop, panel);
      document.body.append(root);
      this.root = root;
      this.pickerWrap = window.createSelect ? window.createSelect(this.picker) : null;
    },
    isOpen() {
      return Boolean(this.root && !this.root.hidden);
    },
    open() {
      if (!this.root) return;
      const current = targetView().settings().cwd || null;
      const dirs = [...new Set([current, ...(prefs().recentWorkspaces || [])].filter(Boolean))];
      this.picker.replaceChildren(...dirs.map((dir) => el("option", null, dir)), el("option", null, "No workspace: user rules only"));
      [...this.picker.options].forEach((option, i) => (option.value = i < dirs.length ? dirs[i] : ""));
      this.cwd = dirs[0] || null;
      this.picker.value = this.cwd || "";
      this.pickerWrap?.syncSelect?.();
      this.renderWeb();
      this.renderCommands();
      this.renderProtected();
      this.root.hidden = false;
      this.releaseTrap?.();
      this.releaseTrap = window.scribeFocusTrap?.bind(this.root.querySelector(".settings-panel"));
      void this.load();
    },
    /** Domains for Limited web access. Scribe's own list (prefs), the same for every workspace. */
    renderWeb() {
      const list = prefs().webAllowlist || [];
      const rows = el("div", "ag-perm-rules");
      for (const domain of list) {
        const row = el("span", "ag-perm-rule");
        row.append(el("code", null, domain), button(icon("close"), "ag-chip-x", () => this.saveWeb(list.filter((d) => d !== domain)), `Remove ${domain}`));
        rows.append(row);
      }
      const input = el("input", "ag-input small ag-perm-add");
      input.placeholder = "Add a domain, e.g. example.com";
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !input.value.trim()) return;
        event.preventDefault();
        void this.saveWeb([...list, input.value.trim()]);
      });
      rows.append(input);
      const actions = el("div", "settings-actions");
      actions.append(button("Reset to defaults", null, () => this.saveWeb(null)));
      const search = el("input", "ag-input small");
      search.value = prefs().searxngUrl || "";
      search.placeholder = "http://192.168.1.20:8080";
      search.spellcheck = false;
      const saveSearch = async () => {
        const value = search.value.trim();
        if (value === (prefs().searxngUrl || "")) return;
        try {
          S.config.prefs = await api("PUT", "/prefs", { searxngUrl: value });
          search.value = prefs().searxngUrl || "";
        } catch (err) {
          notice(err.message);
        }
      };
      search.addEventListener("change", () => void saveSearch());
      search.addEventListener("keydown", (event) => {
        if (event.key === "Enter") search.blur();
      });
      this.web.replaceChildren(
        helpHeading(
          "Web",
          "With web set to Limited, threads may search and fetch only these domains and their subdomains, without asking. Anything else asks you first."
        ),
        rows,
        actions,
        settingRow("SearXNG search", search, {
          hint: "Your SearXNG instance's address. Native threads, and Cursor threads with web Limited or Off, get a web_search tool through it, gated by the thread's web setting. The instance must allow JSON results (search.formats in its settings.yml). Leave empty for no search. Applies to new sessions.",
        })
      );
    },
    /** Commands Native and Cursor's host shell run without asking (prefs.commandAllowlist, #743). The same for every workspace. */
    renderCommands() {
      const list = prefs().commandAllowlist || [];
      const rows = el("div", "ag-perm-rules");
      for (const command of list) {
        const row = el("span", "ag-perm-rule");
        row.append(el("code", null, command), button(icon("close"), "ag-chip-x", () => this.saveCommands(list.filter((c) => c !== command)), `Remove ${command}`));
        rows.append(row);
      }
      const input = el("input", "ag-input small ag-perm-add");
      input.placeholder = "Add a command, e.g. git status";
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !input.value.trim()) return;
        event.preventDefault();
        void this.saveCommands([...list, input.value.trim()]);
      });
      rows.append(input);
      this.scribeCommands.replaceChildren(
        helpHeading(
          "Native and Cursor shell",
          "Commands these threads run without asking, in every thread. A rule matches a command's first words, so git status also covers git status --short. Chained, piped or redirected commands always ask. Always allow on a command ask adds one here."
        ),
        rows
      );
    },
    /** Files and folders no agent reads or writes through Scribe's file gates (prefs.protectedPaths, #898), beside the built-in ones. */
    renderProtected() {
      const list = prefs().protectedPaths || [];
      const rows = el("div", "ag-perm-rules");
      for (const file of list) {
        const row = el("span", "ag-perm-rule");
        row.append(el("code", null, file), button(icon("close"), "ag-chip-x", () => this.saveProtected(list.filter((p) => p !== file)), `Remove ${file}`));
        rows.append(row);
      }
      const input = el("input", "ag-input small ag-perm-add");
      input.placeholder = "Add a full path to a file or folder";
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !input.value.trim()) return;
        event.preventDefault();
        void this.saveProtected([...list, input.value.trim()]);
      });
      rows.append(input);
      this.protectedPaths.replaceChildren(
        helpHeading(
          "Protected paths",
          "Agents can't read or change these through Scribe's file tools, even with a grant. Scribe's data folder, SSH keys, cloud and package credentials and browser profiles are always protected."
        ),
        rows
      );
    },
    async saveProtected(list) {
      try {
        S.config.prefs = await api("PUT", "/prefs", { protectedPaths: list });
        this.renderProtected();
        this.protectedPaths.querySelector(".ag-perm-add")?.focus();
      } catch (err) {
        notice(err.message);
      }
    },
    async saveCommands(list) {
      try {
        S.config.prefs = await api("PUT", "/prefs", { commandAllowlist: list });
        this.renderCommands();
        this.scribeCommands.querySelector(".ag-perm-add")?.focus();
      } catch (err) {
        notice(err.message);
      }
    },
    async saveWeb(list) {
      try {
        S.config.prefs = await api("PUT", "/prefs", { webAllowlist: list });
        this.renderWeb();
        this.web.querySelector(".ag-perm-add")?.focus();
      } catch (err) {
        notice(err.message);
      }
    },
    close() {
      if (!this.isOpen()) return false;
      this.releaseTrap?.();
      this.releaseTrap = null;
      this.root.hidden = true;
      hideHoverTip();
      return true;
    },
    async load() {
      this.body.replaceChildren(el("div", "ag-muted", "Loading…"));
      try {
        const { sets } = await api("GET", `/permissions${this.cwd ? `?cwd=${encodeURIComponent(this.cwd)}` : ""}`);
        this.render(sets);
      } catch (err) {
        this.body.replaceChildren(el("div", "ag-muted", err.message));
      }
    },
    render(sets) {
      this.body.replaceChildren();
      for (const provider of ["claude", "cursor"]) {
        const mine = sets.filter((set) => set.provider === provider);
        if (!mine.length) continue;
        const section = el("section", "settings-section");
        section.append(el("h3", null, PROVIDER_LABEL[provider]), el("p", "settings-hint ag-perm-help", RULE_HELP[provider]));
        for (const set of mine) section.append(this.renderSet(set));
        this.body.append(section);
      }
    },
    renderSet(set) {
      const box = el("div", "ag-perm-set");
      box.dataset.key = `${set.provider}:${set.scope}`;
      const head = el("div", "ag-perm-head");
      head.append(el("strong", null, SCOPE_LABEL[set.scope]), el("span", "ag-perm-path", set.path + (set.exists ? "" : " (created when you add a rule)")));
      box.append(head);
      if (set.error) {
        box.append(el("div", "ag-perm-error", `Can't read this file, so it is left alone: ${set.error}`));
        return box;
      }
      for (const kind of set.kinds) {
        const list = set[kind] || [];
        const group = el("div", `ag-perm-kind k-${kind}`);
        group.append(el("span", "ag-perm-kind-label", KIND_LABEL[kind]));
        const rows = el("div", "ag-perm-rules");
        for (const rule of list) {
          const row = el("span", "ag-perm-rule");
          row.append(el("code", null, rule), button(icon("close"), "ag-chip-x", () => this.save(set, kind, list.filter((r) => r !== rule)), `Remove ${rule}`));
          rows.append(row);
        }
        const input = el("input", "ag-input small ag-perm-add");
        input.placeholder = list.length ? "Add a rule" : kind === "allow" ? (set.provider === "claude" ? "e.g. Bash(npm test:*)" : "e.g. Shell(npm test)") : "Add a rule";
        input.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" || !input.value.trim()) return;
          event.preventDefault();
          void this.save(set, kind, [...list, input.value.trim()]);
        });
        rows.append(input);
        group.append(rows);
        box.append(group);
      }
      return box;
    },
    async save(set, kind, rules) {
      try {
        const { set: next } = await api("PUT", "/permissions", { provider: set.provider, scope: set.scope, cwd: this.cwd, kind, rules });
        const old = this.body.querySelector(`.ag-perm-set[data-key="${set.provider}:${set.scope}"]`);
        const fresh = this.renderSet(next);
        old?.replaceWith(fresh);
        fresh.querySelector(`.k-${kind} .ag-perm-add`)?.focus();
      } catch (err) {
        notice(err.message);
      }
    },
  };

  /* ---------- memories: the notes every chat gets in its instructions (#104, #826) ---------- */

  /** Folders the memory editor offers: the recent ones and those threads work in, as in the workspace picker. */
  function memoryWorkspaces() {
    const hidden = hiddenWorkspaceKeys();
    return [...(prefs().recentWorkspaces || []), ...threadWorkspaces().map((w) => w.path)].filter((dir) => dir && !hidden.has(dirKey(dir)));
  }

  /* ---------- MCP servers: Scribe's one list for every provider (data/agent/mcp.json) ---------- */

  const MCP_SOURCE_LABEL = { claude: "Claude Code", cursor: "Cursor", pi: "Pi", codex: "Codex" };

  /** One line about where a server runs: its command line or URL. */
  function mcpTarget(server) {
    if (server.url) return server.url;
    return [server.command, ...(server.args || [])].filter(Boolean).join(" ");
  }

  function mcpModes(server, defaults) {
    const ids = server.modes || defaults;
    return MODES.filter((m) => ids.includes(m.id)).map((m) => m.label).join(", ") || "no modes";
  }

  /**
   * The dialogs for Scribe's MCP list. The list itself is the harness page's MCP section
   * (harness.js), which opens these over itself through window.scribeChat.mcp.
   */
  const mcpServers = {
    view: null,
    scope: "global",
    /** Told after each saved change. */
    changed: null,
    async load() {
      this.view = await api("GET", "/mcp");
      return this.view;
    },
    /** Sets the layer the dialogs work on. scope is "global" or a workspace folder. */
    async use(scope, changed) {
      await this.load();
      this.scope = scope || "global";
      this.changed = changed || null;
    },
    /** One server's dialog. No name adds a server. */
    async editFrom(scope, name, changed) {
      try {
        await this.use(scope, changed);
      } catch (err) {
        notice(err.message);
        return;
      }
      if (name && !this.layer()[name]) return notice(`${name} is no longer in Scribe's list.`);
      this.edit(name || null);
    },
    async jsonFrom(scope, changed) {
      try {
        await this.use(scope, changed);
      } catch (err) {
        notice(err.message);
        return;
      }
      this.editJson();
    },
    async importFrom(dirs, changed) {
      try {
        await this.use("global", changed);
      } catch (err) {
        notice(err.message);
        return;
      }
      void this.importDialog(dirs);
    },
    /** Copies one discovered server into Scribe's list, asking before each call. */
    async importOne(candidate) {
      this.view = await api("POST", "/mcp/import", { items: [{ scope: candidate.scope, name: candidate.name, server: { ...candidate.server, approve: "ask" } }] });
      notice(`Imported ${candidate.name}. It asks before each call unless the chat has full access.`);
      return this.view;
    },
    async permissionsDialog() {
      const { panel } = modal("ag-mcp");
      const heading = () => helpHeading("Saved MCP permissions", "Revoking a grant applies to future permission checks; full access and servers set to run without asking still bypass approval. Older grants whose configuration no longer matches appear as unavailable servers. Grants for deleted threads are removed automatically.");
      const render = (grants) => {
        const list = el("div", "ag-mcp-list");
        if (!grants.length) list.append(el("div", "ag-muted", "No saved permissions."));
        for (const grant of grants) {
          const row = el("div", "setting-row ag-mcp-row");
          const label = el("span", "ag-mcp-label");
          const name = grant.server?.name || `Unavailable server (${grant.key.slice(0, 12)})`;
          label.append(el("strong", null, name),
            el("span", "ag-mcp-target", grant.tool ? `Tool: ${grant.tool} · All threads` : `All tools · Thread: ${grant.threadTitle || grant.thread}`));
          if (grant.server) label.append(el("span", "ag-mcp-target", grant.server.layer === "global" ? "Everywhere" : grant.server.layer));
          const revoke = button("Revoke", "ag-btn small", async () => {
            revoke.disabled = true;
            try {
              const result = await api("DELETE", "/mcp/permissions", { key: grant.key, tool: grant.tool, thread: grant.thread });
              render(result.grants);
            } catch (err) { notice(err.message); revoke.disabled = false; }
          });
          revoke.setAttribute("aria-label", `Revoke ${name}: ${grant.tool || "all tools"} for ${grant.thread ? grant.threadTitle || grant.thread : "all threads"}`);
          row.append(label, revoke);
          list.append(row);
        }
        panel.replaceChildren(heading(), list);
      };
      panel.append(heading(), el("div", "ag-muted", "Loading…"));
      try { render((await api("GET", "/mcp/permissions")).grants); }
      catch (err) { panel.replaceChildren(heading(), el("p", "ag-source-error", err.message)); }
    },
    /** Servers in other apps' config files, for the global list and these workspaces. */
    async findImports(dirs = []) {
      const query = dirs.filter(Boolean).map((d) => `cwd=${encodeURIComponent(d)}`).join("&");
      return (await api("GET", `/mcp/import${query ? `?${query}` : ""}`)).candidates || [];
    },
    layer() {
      if (this.scope === "global") return this.view.file.mcpServers;
      const key = dirKey(this.scope);
      return Object.values(this.view.file.workspaces).find((w) => dirKey(w.path) === key)?.mcpServers || {};
    },
    async save(servers) {
      try {
        this.view = await api("PUT", "/mcp/layer", { scope: this.scope, servers });
        this.changed?.();
        return true;
      } catch (err) {
        notice(err.message);
        return false;
      }
    },
    /** Add or change one server in the chosen layer. */
    edit(name) {
      const layer = this.layer();
      const server = name ? layer[name] : { modes: this.view.defaultModes };
      const { panel, close } = modal("ag-source ag-mcp-edit");
      const field = (label, input, hint) => {
        const wrap = el("label", "ag-field");
        wrap.append(el("span", "ag-field-label", label), input);
        if (hint) wrap.append(el("span", "ag-muted ag-field-hint", hint));
        return wrap;
      };
      const input = (value, placeholder) => {
        const node = el("input", "ag-input");
        node.value = value || "";
        node.placeholder = placeholder;
        node.spellcheck = false;
        return node;
      };
      const area = (value, placeholder) => {
        const node = el("textarea", "ag-input ag-source-models");
        node.value = value;
        node.placeholder = placeholder;
        node.spellcheck = false;
        return node;
      };
      const pairs = (map, sep) =>
        Object.entries(map || {})
          .map(([k, v]) => `${k}${sep}${v}`)
          .join("\n");
      const parsePairs = (text, sep) => {
        const out = {};
        for (const line of text.split("\n")) {
          const at = line.indexOf(sep);
          if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + sep.length).trim();
        }
        return out;
      };
      const nameInput = input(name, "e.g. github");
      let kind = server.url ? "url" : "command";
      const command = input(server.command, "e.g. npx");
      const args = area((server.args || []).join("\n"), "One argument per line");
      const env = area(pairs(server.env, "="), "KEY=value, one per line");
      const cwd = input(server.cwd, "The thread's workspace");
      const url = input(server.url, "https://example.com/mcp");
      const sse = el("input");
      sse.type = "checkbox";
      sse.checked = server.type === "sse";
      const sseLabel = el("label", "ag-check");
      sseLabel.append(sse, el("span", null, "Server-sent events (older servers)"));
      const headers = area(pairs(server.headers, ": "), "Header: value, one per line");
      const commandFields = el("div", "ag-mcp-fields");
      commandFields.append(field("Command", command), field("Arguments", args), field("Working folder", cwd), field("Environment", env, "${VAR} takes a variable from Scribe's environment."));
      const urlFields = el("div", "ag-mcp-fields");
      urlFields.append(field("URL", url), sseLabel, field("Headers", headers, "${VAR} takes a variable from Scribe's environment."));
      const syncKind = () => {
        commandFields.hidden = kind !== "command";
        urlFields.hidden = kind !== "url";
      };
      const kindTrack = choiceTrack(
        [
          { id: "command", label: "Command" },
          { id: "url", label: "URL" },
        ],
        () => kind,
        (id) => {
          kind = id;
          syncKind();
        }
      );
      syncKind();
      const modes = el("div", "ag-mcp-modes");
      const modeBoxes = MODES.map((mode) => {
        const box = el("input");
        box.type = "checkbox";
        box.value = mode.id;
        box.checked = (server.modes || this.view.defaultModes).includes(mode.id);
        const label = el("label", "ag-check");
        label.append(box, el("span", null, mode.label));
        modes.append(label);
        return box;
      });
      const autoBox = el("input");
      autoBox.type = "checkbox";
      autoBox.checked = server.approve === "auto";
      const auto = el("label", "ag-check");
      auto.append(autoBox, el("span", null, "Run its tools without asking"));
      // Per-tool settings: Ask follows the server's setting, Allow runs without asking, Disable hides the tool.
      const policies = { ...(server.tools || {}) };
      const toolList = el("div", "ag-mcp-tools");
      const toolRow = (tool) => {
        const row = el("div", "setting-row ag-mcp-tool");
        const select = el("select");
        for (const [id, text] of [["ask", "Ask"], ["allow", "Allow"], ["disable", "Disable"]]) {
          const option = el("option", null, text);
          option.value = id;
          select.append(option);
        }
        select.value = policies[tool] || "ask";
        select.setAttribute("aria-label", `${tool}: permission`);
        select.addEventListener("change", () => {
          if (select.value === "ask") delete policies[tool];
          else policies[tool] = select.value;
        });
        row.append(el("code", "ag-mcp-tool-name", tool), window.createSelect ? window.createSelect(select) : select);
        return row;
      };
      const showTools = (names) => toolList.replaceChildren(...[...new Set(names)].sort().map(toolRow));
      showTools(Object.keys(policies));
      const tools = el("div", "ag-field");
      tools.append(el("span", "ag-field-label", "Tools"), toolList);
      if (name) {
        const status = el("span", "ag-muted");
        const load = button("List tools", "ag-btn small", async () => {
          load.disabled = true;
          status.textContent = "Starting the server…";
          try {
            const probe = await api("POST", "/harness/mcp/probe", { name, cwd: this.scope === "global" ? null : this.scope });
            if (probe.error) throw new Error(probe.error);
            showTools([...probe.tools.map((tool) => tool.name), ...Object.keys(policies)]);
            status.textContent = probe.tools.length ? "" : "It has no tools.";
            load.hidden = true;
          } catch (err) {
            status.textContent = `Could not list its tools: ${err.message}`;
            load.disabled = false;
          }
        });
        const bar = el("div", "ag-mcp-tools-bar");
        bar.append(load, status);
        tools.append(bar);
      }
      tools.append(el("span", "ag-muted ag-field-hint", name ? "Allow runs a tool without asking; Disable hides it from agents." : "Save the server to set its tools."));
      const error = el("p", "ag-source-error");
      error.hidden = true;
      const save = async () => {
        const id = nameInput.value.trim();
        const fail = (text) => {
          error.textContent = text;
          error.hidden = false;
        };
        if (!/^[A-Za-z0-9_.-]{1,48}$/.test(id)) return fail("Use letters, digits, dot, dash or underscore for the name.");
        if (id !== name && layer[id]) return fail(`There is already a server named ${id} here.`);
        const next = { ...server };
        for (const key of ["command", "args", "cwd", "env", "url", "headers", "type"]) delete next[key];
        if (kind === "command") {
          if (!command.value.trim()) return fail("Enter the command that starts the server.");
          next.command = command.value.trim();
          const list = args.value
            .split("\n")
            .map((a) => a.trim())
            .filter(Boolean);
          if (list.length) next.args = list;
          if (cwd.value.trim()) next.cwd = cwd.value.trim();
          const vars = parsePairs(env.value, "=");
          if (Object.keys(vars).length) next.env = vars;
        } else {
          if (!/^https?:\/\//i.test(url.value.trim())) return fail("Enter the server's http(s) URL.");
          next.url = url.value.trim();
          if (sse.checked) next.type = "sse";
          const map = parsePairs(headers.value, ":");
          if (Object.keys(map).length) next.headers = map;
        }
        next.modes = modeBoxes.filter((b) => b.checked).map((b) => b.value);
        if (autoBox.checked) next.approve = "auto";
        else delete next.approve;
        if (Object.keys(policies).length) next.tools = { ...policies };
        else delete next.tools;
        const servers = { ...layer };
        if (name && name !== id) delete servers[name];
        servers[id] = next;
        if (await this.save(servers)) close();
      };
      const actions = el("div", "ag-modal-actions");
      if (name) {
        actions.append(
          button("Remove", "ag-btn ghost danger", async () => {
            if (!(await app()?.confirm?.(`Remove ${name}? Threads lose its tools from their next session.`, "Remove"))) return;
            const servers = { ...layer };
            delete servers[name];
            if (await this.save(servers)) close();
          })
        );
      }
      actions.append(el("span", "ag-grow"), button("Cancel", "ag-btn", close), button(name ? "Save" : "Add", "ag-btn primary", save));
      panel.append(
        el("h2", "ag-modal-title", name ? `Edit ${name}` : "Add an MCP server"),
        el("p", "ag-modal-hint", this.scope === "global" ? "Applies everywhere." : `Applies in ${this.scope}.`),
        field("Name", nameInput),
        kindTrack,
        commandFields,
        urlFields,
        field("Modes", modes, "Threads in these modes get its tools. Pages covers board workers and page chats."),
        auto,
        tools,
        error,
        actions
      );
      setTimeout(() => (name ? command : nameInput).focus(), 0);
    },
    /** The chosen layer as JSON, for pasting servers from another app's mcp.json. */
    editJson() {
      const { panel, close } = modal("ag-source ag-mcp-json");
      const text = el("textarea", "ag-input ag-source-models ag-mcp-json-text");
      text.spellcheck = false;
      text.value = JSON.stringify({ mcpServers: this.layer() }, null, 2);
      const error = el("p", "ag-source-error");
      error.hidden = true;
      const save = async () => {
        let parsed;
        try {
          parsed = JSON.parse(text.value);
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          return;
        }
        const servers = parsed && typeof parsed === "object" && parsed.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : parsed;
        if (await this.save(servers || {})) close();
      };
      const actions = el("div", "ag-modal-actions");
      actions.append(el("span", "ag-grow"), button("Cancel", "ag-btn", close), button("Save", "ag-btn primary", save));
      panel.append(
        el("h2", "ag-modal-title", this.scope === "global" ? "Servers everywhere" : `Servers in ${this.scope}`),
        el("p", "ag-modal-hint", 'The usual mcpServers shape, so you can paste from another app\'s mcp.json. Scribe\'s own fields: enabled, modes (code, plan, ask, board) and approve ("ask" or "auto"), and tools ({ "tool": "allow" or "disable" }). Unknown fields are dropped.'),
        text,
        error,
        actions
      );
      setTimeout(() => text.focus(), 0);
    },
    /** A separate, explicit choice after import; never edits Cursor as part of copying. */
    cursorCleanupDialog(items) {
      const { panel, close } = modal("ag-source ag-mcp-import");
      const list = el("div", "ag-mcp-list");
      for (const file of new Set(items.map((c) => c.file))) {
        const row = el("div", "ag-mcp-label");
        row.append(el("code", "ag-mcp-target", file), el("span", null, items.filter((c) => c.file === file).map((c) => c.name).join(", ")));
        list.append(row);
      }
      const error = el("p", "ag-source-error");
      const actions = el("div", "ag-modal-actions");
      const keep = button("Keep Cursor entries", "ag-btn", close);
      const remove = button("Back up and remove Cursor entries", "ag-btn primary", async () => {
        keep.disabled = remove.disabled = true;
        try {
          const { results } = await api("POST", "/mcp/import/cursor-cleanup", { items });
          list.replaceChildren();
          for (const result of results) {
            const row = el("div", "ag-mcp-label");
            row.append(el("code", "ag-mcp-target", result.file));
            if (result.error) row.append(el("p", "ag-source-error", `Left unchanged: ${result.error}`));
            else row.append(el("span", null, `Removed: ${result.names.join(", ")}`));
            if (result.backup) row.append(el("code", "ag-mcp-target", `Backup: ${result.backup}`));
            list.append(row);
          }
          actions.replaceChildren(button("Done", "ag-btn primary", close));
        } catch (err) {
          error.textContent = err.message;
          keep.disabled = remove.disabled = false;
        }
      });
      actions.append(keep, remove);
      panel.append(
        el("h2", "ag-modal-title", "Remove imported entries from Cursor?"),
        el("p", "ag-modal-hint", "Import succeeded. Cursor also loads its own MCP files, which can duplicate these servers and bypass Scribe's mode and approval settings in Full access."),
        el("p", "ag-modal-hint", "This removes only the entries listed below from Cursor's files. They will also stop being available in Cursor outside Scribe. Scribe keeps the imported copies. Each file gets an exact backup beside it before editing."),
        list,
        el("p", "ag-modal-hint", "To undo, copy the backup over its original file. Restart Cursor and start a new Scribe chat to use the changed configuration."),
        error, actions
      );
    },
    /** Pick servers from other apps to copy into Scribe's list. */
    async importDialog(dirs) {
      const { panel, close } = modal("ag-source ag-mcp-import");
      const title = () => el("h2", "ag-modal-title", "Import MCP servers");
      panel.append(title(), el("div", "ag-muted", "Looking…"));
      let candidates = [];
      try {
        candidates = await this.findImports(dirs);
      } catch (err) {
        panel.replaceChildren(title(), el("p", "ag-source-error", err.message));
        return;
      }
      const picked = new Set();
      const sources = new Set(Object.keys(MCP_SOURCE_LABEL));
      const filter = el("input", "ag-input small ag-grow");
      filter.placeholder = "Filter by name, app, folder or command";
      filter.spellcheck = false;
      const sourceBar = el("div", "ag-mcp-modes");
      const list = el("div", "ag-mcp-list ag-mcp-candidates");
      const count = el("span", "ag-muted");
      const visible = () => {
        const q = filter.value.trim().toLowerCase();
        return candidates.filter((c) => sources.has(c.source) && (!q || [c.name, MCP_SOURCE_LABEL[c.source], c.scope, mcpTarget(c.server)].join(" ").toLowerCase().includes(q)));
      };
      const syncCount = () => (count.textContent = `${picked.size} selected`);
      const renderList = () => {
        list.replaceChildren();
        const shown = visible();
        if (!shown.length) list.append(el("div", "ag-muted", candidates.length ? "Nothing matches." : "No servers found in Claude Code, Cursor, Pi or Codex."));
        for (const c of shown) {
          const box = el("input");
          box.type = "checkbox";
          box.checked = picked.has(c);
          box.addEventListener("change", () => {
            if (box.checked) picked.add(c);
            else picked.delete(c);
            syncCount();
          });
          const row = el("label", "ag-check ag-mcp-candidate");
          const text = el("span", "ag-mcp-label");
          text.append(
            el("strong", null, c.name),
            el("span", "ag-muted", ` · ${MCP_SOURCE_LABEL[c.source]} · ${c.scope === "global" ? "everywhere" : c.scope}${c.exists ? " · replaces Scribe's" : ""}`),
            el("code", "ag-mcp-target", mcpTarget(c.server))
          );
          row.append(box, text);
          list.append(row);
        }
      };
      for (const [id, label] of Object.entries(MCP_SOURCE_LABEL)) {
        if (!candidates.some((c) => c.source === id)) continue;
        const box = el("input");
        box.type = "checkbox";
        box.checked = true;
        box.addEventListener("change", () => {
          if (box.checked) sources.add(id);
          else sources.delete(id);
          renderList();
        });
        const l = el("label", "ag-check");
        l.append(box, el("span", null, label));
        sourceBar.append(l);
      }
      filter.addEventListener("input", renderList);
      const all = (on) => {
        for (const c of visible()) on ? picked.add(c) : picked.delete(c);
        renderList();
        syncCount();
      };
      const run = async () => {
        if (!picked.size) return;
        try {
          this.view = await api("POST", "/mcp/import", { items: [...picked].map((c) => ({ scope: c.scope, name: c.name, server: c.server })) });
        } catch (err) {
          notice(err.message);
          return;
        }
        close();
        this.changed?.();
        notice(`Imported ${picked.size} server${picked.size === 1 ? "" : "s"}.`);
        const cursor = [...picked].filter((c) => c.source === "cursor");
        if (cursor.length) this.cursorCleanupDialog(cursor);
      };
      const tools = el("div", "ag-modal-actions");
      tools.append(filter, button("All", "ag-btn small", () => all(true)), button("None", "ag-btn small", () => all(false)));
      const actions = el("div", "ag-modal-actions");
      actions.append(count, el("span", "ag-grow"), button("Cancel", "ag-btn", close), button("Import", "ag-btn primary", run));
      panel.replaceChildren(
        title(),
        helpHeading("Sources", "From Claude Code (~/.claude.json, .mcp.json), Cursor (~/.cursor/mcp.json, .cursor/mcp.json), Pi (~/.pi) and Codex (~/.codex/config.toml). Workspace servers keep their folder; the other apps' files are left as they are."),
        sourceBar,
        tools,
        list,
        actions
      );
      renderList();
      syncCount();
      setTimeout(() => filter.focus(), 0);
    },
  };

  const agentSettings = {
    categories: null,
    status: null,
    mount() {
      const panel = el("div", "settings-panel");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-labelledby", "ag-settings-title");
      const title = el("h2", "settings-title", "Agent settings");
      title.id = "ag-settings-title";

      const providers = el("section", "settings-section");
      this.status = el("div", "ag-settings-status");
      const actions = el("div", "settings-actions");
      actions.append(
        button("Refresh models", null, async () => {
          for (const provider of PROVIDERS) {
            if (!providerAvailable(provider)) continue;
            const data = await api("GET", `/models?provider=${provider}&refresh=1`).catch(() => null);
            if (data?.models?.length) S.config.models[provider] = data.models;
          }
          notice("Models refreshed");
          requestRender();
        })
      );
      actions.append(
        button("Allowlists…", null, () => {
          this.close();
          allowlists.open();
        })
      );
      // MCP servers, skills, hooks and the rest live on the harness page (harness.js).
      actions.append(
        button("Advanced settings…", null, () => {
          this.close();
          window.scribeHarness?.open();
        })
      );
      providers.append(
        helpHeading(
          "Providers",
          "Cursor runs through the Cursor SDK (log in below, or set CURSOR_API_KEY); Claude through the Claude Agent SDK (log in below, or set ANTHROPIC_API_KEY); Codex through the Codex SDK (log in below, or set CODEX_API_KEY). Native is Scribe's own harness: OpenAI-compatible endpoints you add as model sources, plus providers whose API key is set in the environment."
        ),
        this.status,
        actions
      );

      const cursor = el("section", "settings-section");
      const hostShell = switchControl(
        () => Boolean(prefs().cursorHostShell),
        () => {
          const on = !prefs().cursorHostShell;
          S.config.prefs = { ...prefs(), cursorHostShell: on };
          api("PUT", "/prefs", { cursorHostShell: on })
            .then((next) => {
              S.config.prefs = next;
              requestRender("chrome");
            })
            .catch((err) => {
              S.config.prefs = { ...prefs(), cursorHostShell: !on };
              hostShell.setAttribute("aria-checked", String(!on));
              notice(err.message);
            });
        }
      );
      cursor.append(
        el("h3", null, "Cursor"),
        settingRow("Ask before shell commands (experimental)", hostShell, {
          id: "ag-cursor-shell-label",
          hint: "The Cursor SDK can't ask you before a tool runs. With this on, Code and Plan threads set to Ask or Edits get Scribe's own shell tool instead of Cursor's: you approve each command, and Scribe runs it outside Cursor's sandbox. File edits still go through Auto-review. Board workers keep Cursor's shell. Applies from a thread's next message.",
        })
      );

      const helpers = el("section", "settings-section");
      const helpersOn = switchControl(
        () => prefs().helpers !== false,
        () => {
          const on = prefs().helpers === false;
          S.config.prefs = { ...prefs(), helpers: on };
          api("PUT", "/prefs", { helpers: on })
            .then((next) => {
              S.config.prefs = next;
            })
            .catch((err) => {
              S.config.prefs = { ...prefs(), helpers: !on };
              helpersOn.setAttribute("aria-checked", String(!on));
              notice(err.message);
            });
        }
      );
      helpers.append(
        el("h3", null, "Helper agents"),
        settingRow("Agents can hand tasks to other models", helpersOn, {
          id: "ag-helpers-label",
          hint: "When you tell an agent to, it can give a task to another provider or model, such as one you host yourself, and check the result. The helper is a thread of its own in the same folder, with the same mode and permissions. You are asked before each new helper unless the thread has Full access.",
        })
      );
      const forkSummaries = el("section", "settings-section");
      forkSummaries.append(helpHeading("Summary models", "Choose a model for summaries written by Scribe, including forks and Native context compaction. Claude, Codex, and Cursor manage their own context compaction, including provider /compact commands; this setting does not apply to those summaries."));
      this.forkSummaryRows = el("div");
      forkSummaries.append(this.forkSummaryRows);
      this.forkSummarizers = new Map();
      const utilities = el("section", "settings-section");
      utilities.append(el("h3", null, "Utility agent"), settingRow("Main utility agent", this.summarizerButton(), {
        id: "ag-summarizer-label",
        hint: "Handles palette AI search. If unavailable or out of usage, tries Cursor, Claude, Codex, then Native using their fork-summary models (or their last chat model when no summary model is set).",
      }));

      const memory = el("section", "settings-section");
      const memoryOn = switchControl(
        () => prefs().memory !== false,
        () => {
          const on = prefs().memory === false;
          S.config.prefs = { ...prefs(), memory: on };
          api("PUT", "/prefs", { memory: on })
            .then((next) => {
              S.config.prefs = next;
            })
            .catch((err) => {
              S.config.prefs = { ...prefs(), memory: !on };
              memoryOn.setAttribute("aria-checked", String(!on));
              notice(err.message);
            });
        }
      );
      // The list itself (#840), loaded again each time settings open.
      const memoryList = window.scribeMemories?.browser({ keep: true, workspaces: memoryWorkspaces, off: () => prefs().memory === false }) || el("div");
      memory.append(
        el("h3", null, "Memory"),
        settingRow("Agents share memories", memoryOn, {
          id: "ag-memory-label",
          hint: "Chats on every provider get the saved memories in their instructions and can save new ones: corrections you gave, mistakes to avoid, facts about a project. Each save shows as a note in that chat. Off, chats get none and cannot save any; the saved ones are kept. Applies from a thread's next message.",
        }),
        memoryList
      );

      const instructions = el("section", "settings-section");
      instructions.append(helpHeading("App instructions", "Guidance Scribe adds to every chat's instructions. Turned off, it is left out of new chats."));
      for (const { id, label, hint } of APP_INSTRUCTIONS) {
        const control = switchControl(
          () => !(prefs().instructionsOff || []).includes(id),
          () => {
            const before = prefs().instructionsOff || [];
            const next = before.includes(id) ? before.filter((x) => x !== id) : [...before, id];
            S.config.prefs = { ...prefs(), instructionsOff: next };
            api("PUT", "/prefs", { instructionsOff: next })
              .then((saved) => { S.config.prefs = saved; })
              .catch((err) => {
                S.config.prefs = { ...prefs(), instructionsOff: before };
                control.setAttribute("aria-checked", String(!before.includes(id)));
                notice(err.message);
              });
          }
        );
        instructions.append(settingRow(label, control, { id: `ag-instruction-${id}`, ...(hint ? { hint } : {}) }));
      }

      const logins = el("section", "settings-section");
      this.logins = el("div", "ag-sources");
      logins.append(
        helpHeading("Native logins", "Use a subscription's models in Native. Each login has its own token, separate from the Codex app's."),
        this.logins
      );

      const sources = el("section", "settings-section");
      this.sources = el("div", "ag-sources");
      const sourceActions = el("div", "settings-actions");
      sourceActions.append(button("Add source…", null, () => editSource(null)));
      sources.append(
        helpHeading(
          "Model sources",
          "OpenAI-compatible endpoints (OpenRouter, LM Studio, Ollama, vLLM, llama.cpp…) for the native harness. Native also offers the models of providers whose API key is set in the environment (OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, …)."
        ),
        this.sources,
        sourceActions
      );

      const usage = el("section", "settings-section");
      this.usage = el("div", "ag-usage-list");
      usage.append(el("h3", null, "Plan usage"), this.usage);
      for (const [provider, label] of [["claude", "Claude (Haiku)"], ["codex", "Codex (Luna)"]]) {
        const control = switchControl(
          () => Boolean(prefs().usageWindowStarts?.[provider]),
          () => {
            const before = { claude: false, codex: false, ...prefs().usageWindowStarts };
            const next = { ...before, [provider]: !before[provider] };
            S.config.prefs = { ...prefs(), usageWindowStarts: next };
            api("PUT", "/prefs", { usageWindowStarts: next })
              .then((saved) => { S.config.prefs = saved; })
              .catch((err) => {
                S.config.prefs = { ...prefs(), usageWindowStarts: before };
                control.setAttribute("aria-checked", String(before[provider]));
                notice(err.message);
              });
          }
        );
        usage.append(settingRow(`Start the next 5-hour window · ${label}`, control, {
          id: `ag-window-start-${provider}`,
          hint: "While Scribe is running, send a short hello ten minutes after the provider's reported five-hour reset. Uses a little subscription usage, with no chat or workspace context. Skips ongoing work, exhausted weekly usage and unavailable subscription access; failed sends are not retried for that window.",
        }));
      }

      const chat = el("section", "settings-section");
      chat.append(
        el("h3", null, "Chat"),
        settingRow(
          "Agent button in the top bar",
          switchControl(
            () => sharedPrefs().getItem(LS.button) !== "0",
            () => {
              sharedPrefs().setItem(LS.button, sharedPrefs().getItem(LS.button) === "0" ? "1" : "0");
              applyButton();
            }
          ),
          { id: "ag-button-label" }
        ),
        settingRow(
          "Suggestions in a new thread",
          switchControl(
            () => sharedPrefs().getItem(LS.tips) !== "0",
            () => {
              sharedPrefs().setItem(LS.tips, sharedPrefs().getItem(LS.tips) === "0" ? "1" : "0");
              for (const view of views()) if (!view.thread() || !S.details.get(view.threadId)?.items.length) view.renderTranscript();
            }
          ),
          { id: "ag-tips-label" }
        ),
        settingRow(
          "Presets in a new thread",
          switchControl(
            () => sharedPrefs().getItem(LS.presets) !== "0",
            () => {
              sharedPrefs().setItem(LS.presets, sharedPrefs().getItem(LS.presets) === "0" ? "1" : "0");
              for (const view of views()) if (!view.thread()) view.renderTranscript();
            }
          ),
          {
            id: "ag-presets-label",
            hint: "An empty chat lists the page in front (Board, full web, scoped to that page) and your workspaces (Auto review, limited web, no worktree). Picking one sets the new thread up that way.",
          }
        ),
        settingRow(
          "Compact thread list",
          switchControl(
            () => compactThreads(),
            () => {
              sharedPrefs().setItem(LS.compact, compactThreads() ? "0" : "1");
              renderLists();
            }
          ),
          { id: "ag-compact-label", hint: "Each thread shows only its title, provider, status and changes, in a smaller font with less spacing." }
        ),
        settingRow(
          "Show reasoning expanded",
          switchControl(
            () => sharedPrefs().getItem(LS.reasoning) === "1",
            () => {
              sharedPrefs().setItem(LS.reasoning, sharedPrefs().getItem(LS.reasoning) === "1" ? "0" : "1");
              requestRender();
            }
          ),
          { id: "ag-reasoning-label" }
        ),
        settingRow(
          "Send messages with",
          choiceTrack(SEND_KEY, sendKey, (id) => {
            sharedPrefs().setItem(LS.sendKey, id);
            for (const view of views()) view.renderComposerBar();
          }),
          {
            id: "ag-send-key-label",
            hint: "Shift+Enter always inserts a line break. Ctrl+Enter always sends.",
          }
        ),
        settingRow(
          "Sending while the agent works",
          choiceTrack(RUNNING_SEND, runningSend, (id) => {
            sharedPrefs().setItem(LS.runningSend, id);
            for (const view of views()) view.renderComposerBar();
          }),
          {
            id: "ag-running-send-label",
            hint: "Steer hands the message to the running turn ahead of any queued ones. Alt+Enter or right-clicking Send does the other.",
          }
        ),
        settingRow(
          "Enter on an empty box sends a queued message",
          choiceTrack(EMPTY_ENTER, emptyEnter, (id) => {
            sharedPrefs().setItem(LS.emptyEnter, id);
            for (const view of views()) view.renderTranscript();
          }),
          {
            id: "ag-empty-enter-label",
            hint: "While the agent works. Steer hands it to the running turn, which reads it at the next safe stop; pressing Enter again stops the turn and sends it. Send now always stops the turn and sends it.",
          }
        )
      );

      const keys = el("section", "settings-section");
      const modeTrack = el("div", "button-track text-track");
      modeTrack.setAttribute("role", "group");
      this.modeButtons = new Map();
      for (const rung of APPROVALS) {
        const control = button(rung.label, null, () => void this.toggleCycleMode(rung.id));
        this.modeButtons.set(rung.id, control);
        modeTrack.append(control);
      }
      this.renderCycleModes();
      chat.append(settingRow("Access cycling", modeTrack, {
        id: "ag-cycle-modes-label",
        hint: "Choose which rungs Ctrl+Shift+' cycles through. All of them remain in the access picker.",
      }));
      const list = el("div", "ag-keys");
      const listKeys = () => list.replaceChildren(...KEYS().flatMap(([combo, what]) => [el("kbd", null, combo), el("span", null, what)]));
      listKeys();
      window.scribeKeymap.onChange(listKeys);
      keys.append(el("h3", null, "Keys"), list);

      panel.append(title, providers, cursor, helpers, forkSummaries, memory, instructions, sources, usage, chat, keys);
      this.categories = window.scribeSettingsUI.mount(panel, [
        { label: "Providers", sections: [providers, cursor, logins, sources, usage] },
        { label: "Chat", sections: [chat] },
        { label: "Instructions", sections: [instructions] },
        { label: "Memory", sections: [memory] },
        { label: "Helpers & utilities", sections: [helpers, utilities, forkSummaries] },
        { label: "Keys", sections: [keys] },
      ], {
        close: () => this.close(),
        before: { label: "← General settings", run: () => app()?.openSettings?.() },
        // The full panel on what chats are given and how they use it (harness.js).
        after: { label: "Agent harness →", run: () => {
          this.close();
          window.scribeHarness?.open();
        } },
      });

    },
    renderCycleModes() {
      for (const [id, control] of this.modeButtons || []) {
        control.setAttribute("aria-pressed", String(!(prefs().disabledModes || []).includes(id)));
      }
    },
    async toggleCycleMode(id) {
      const disabled = prefs().disabledModes || [];
      const disabledModes = disabled.includes(id) ? disabled.filter((rung) => rung !== id) : [...disabled, id];
      for (const control of this.modeButtons.values()) control.disabled = true;
      try {
        S.config.prefs = await api("PUT", "/prefs", { disabledModes });
      } catch (err) {
        notice(err.message);
      } finally {
        this.renderCycleModes();
        for (const control of this.modeButtons.values()) control.disabled = false;
      }
    },
    renderStatus() {
      if (!this.status) return;
      this.status.replaceChildren();
      for (const p of S.config.providers) {
        const loginExpired = p.id === "codex" && S.config.limits?.codex?.availability === "authentication_required";
        // A login started from another device's UI (#909): a code to enter there, or one to paste here.
        const pending = this.pendingLogin?.id === p.id ? this.pendingLogin : null;
        const row = el("div", "setting-row");
        const label = el("span");
        const detail = pending?.userCode ? `Enter code ${pending.userCode} on the login page` : pending?.paste ? "Sign in, then paste the code the page shows" : loginExpired ? "Login missing or expired" : p.detail || "";
        label.append(el("strong", null, p.label), el("span", "ag-muted", ` · ${detail}`));
        const actions = el("span", "settings-actions");
        row.append(label, actions);
        if (loginExpired || (p.login && !p.available)) {
          actions.append(
            button(loginExpired ? "Log in again" : "Log in", "ag-btn", async () => {
              try {
                const res = await api("POST", `/${p.id}/login`);
                if (res?.url) window.open(res.url, "_blank", "noopener");
                const started = res?.userCode || res?.paste ? { id: p.id, ...res } : null;
                this.pendingLogin = started;
                if (started) this.renderStatus();
                else notice("Finish the login in your browser.");
                // The login finishes in the daemon; pick it up when it does.
                for (let i = 0; i < 100; i += 1) {
                  await new Promise((resolve) => setTimeout(resolve, 3000));
                  await loadConfig();
                  if (providerAvailable(p.id) && !(p.id === "codex" && S.config.limits?.codex?.availability === "authentication_required")) break;
                }
                if (this.pendingLogin === started) this.pendingLogin = null;
                agentSettings.renderStatus();
                requestRender();
              } catch (err) {
                notice(err.message);
              }
            })
          );
        } else if (!p.available || !p.logout) {
          actions.append(el("span", p.available ? "ag-tag ok" : "ag-tag", p.available ? "Ready" : "Unavailable"));
        }
        // Claude with several accounts (#452): + signs another in; once there are more, the accounts popup replaces Log out.
        if (p.id === "claude" && (p.logout || p.accounts)) {
          actions.append(button(icon("plus"), "ag-btn small", () => addClaudeAccount(), "Add another Claude account"));
        }
        if (p.id === "claude" && p.accounts) {
          actions.append(button(`${p.accounts} account${p.accounts === 1 ? "" : "s"}`, "ag-btn small", () => openClaudeAccounts()));
        } else if (p.logout) {
          const logout = button("Log out", "ag-btn small", async () => {
            logout.disabled = true;
            try {
              await api("POST", `/${p.id}/logout`);
              await loadConfig();
              agentSettings.renderStatus();
              requestRender();
            } catch (err) {
              notice(err.message);
            } finally {
              logout.disabled = false;
            }
          });
          if (p.id === "codex" || p.id === "claude") {
            const hint = `Also logs out ${p.id === "codex" ? "the Codex CLI" : "Claude Code"} on this computer.`;
            logout.dataset.tooltip = hint;
            logout.setAttribute("aria-description", hint);
          }
          actions.append(logout);
        }
        this.status.append(row);
        if (pending?.url) actions.prepend(button("Open page", "ag-btn small", () => window.open(pending.url, "_blank", "noopener")));
        if (pending?.paste) {
          const field = el("input", "ag-input");
          field.placeholder = "Paste the code from the sign-in page";
          field.setAttribute("aria-label", `${p.label} sign-in code`);
          const submit = button("Submit", "ag-btn small", async () => {
            if (!field.value.trim()) return;
            submit.disabled = true;
            try {
              await api("POST", `/${p.id}/login/code`, { code: field.value.trim() });
              field.value = "";
              notice("Code sent. Finishing the login…");
            } catch (err) {
              notice(err.message);
            } finally {
              submit.disabled = false;
            }
          });
          const paste = el("div", "setting-row");
          paste.append(field, submit);
          this.status.append(paste);
        }
      }
    },
    async renderSources() {
      if (!this.sources) return;
      let list = [];
      try {
        list = (await api("GET", "/model-sources")).sources || [];
      } catch (err) {
        this.sources.replaceChildren(el("div", "ag-muted", err.message));
        return;
      }
      this.sources.replaceChildren();
      if (!list.length) this.sources.append(el("div", "ag-muted", "None yet."));
      for (const source of list) {
        const row = el("div", "setting-row");
        const label = el("span");
        const models = source.models.length ? `${source.models.length} model${source.models.length === 1 ? "" : "s"}` : "models from the endpoint";
        label.append(el("strong", null, source.name), el("span", "ag-muted", ` · ${source.baseUrl} · ${models}${source.hasKey ? "" : " · no key"}`));
        row.append(label, button("Edit", "ag-btn small", () => editSource(source)));
        this.sources.append(row);
      }
    },
    /** Native's subscription logins; while one is pending, checks again every 2 s. */
    async renderLogins() {
      if (!this.logins) return;
      clearTimeout(this.loginPoll);
      let list = [];
      try {
        list = (await api("GET", "/pi/logins")).logins || [];
      } catch (err) {
        this.logins.replaceChildren(el("div", "ag-muted", err.message));
        return;
      }
      const pending = list.some((login) => login.state === "pending");
      // A login just ended: Native's models and plan windows follow it.
      if (this.loginsPending && !pending) void sourcesChanged();
      this.loginsPending = pending;
      const call = async (method, path, body) => {
        try {
          return await api(method, path, body);
        } catch (err) {
          notice(err.message);
          return null;
        } finally {
          void this.renderLogins();
        }
      };
      this.logins.replaceChildren();
      for (const login of list) {
        const row = el("div", "setting-row");
        const label = el("span");
        const state = login.state === "in" ? "Logged in" : login.state === "expired" ? "Login expired" :
          login.state === "pending" ? (login.userCode ? `Enter code ${login.userCode} on the login page` : "Finish the login in your browser") :
          login.error ? `Login failed: ${login.error}` : "Not logged in";
        label.append(el("strong", null, login.label), el("span", "ag-muted", ` · ${state}`));
        const actions = el("span", "settings-actions");
        if (login.state === "pending") {
          if (login.url) actions.append(button("Open page", "ag-btn small", () => window.open(login.url, "_blank", "noopener")));
          actions.append(button("Cancel", "ag-btn small", () => call("POST", `/pi/logins/${login.id}/cancel`)));
        } else if (login.state === "in") {
          actions.append(button("Log out", "ag-btn small", () => call("DELETE", `/pi/logins/${login.id}`)));
        } else {
          actions.append(button(login.state === "expired" ? "Log in again" : "Log in", "ag-btn", async () => {
            const res = await call("POST", `/pi/logins/${login.id}`);
            if (res?.login?.url) window.open(res.login.url, "_blank", "noopener");
          }));
        }
        row.append(label, actions);
        this.logins.append(row);
        if (login.state === "pending" && login.paste) {
          // The flow's callback port was taken (another login running): the redirect URL goes in by hand.
          const field = el("input", "ag-input");
          field.placeholder = "Paste the redirect URL from the browser";
          field.setAttribute("aria-label", login.paste);
          const paste = el("div", "setting-row");
          paste.append(field, button("Submit", "ag-btn small", () => field.value.trim() && call("POST", `/pi/logins/${login.id}/answer`, { value: field.value.trim() })));
          this.logins.append(paste);
        }
      }
      if (pending && this.isOpen()) this.loginPoll = setTimeout(() => void this.renderLogins(), 2000);
    },
    isOpen() {
      return Boolean(this.categories?.isOpen());
    },
    renderUsage() {
      if (!this.usage || !this.isOpen()) return;
      this.usage.replaceChildren(...["claude", "codex", "cursor"].filter((p) => S.config.providers.some((x) => x.id === p)).map(usageMeters));
      for (const provider of ["claude", "codex"]) {
        const limits = S.config.limits?.[provider];
        // Several Claude accounts: each one's own window start.
        const rows = provider === "claude" && limits?.accounts?.length
          ? limits.accounts.map((a) => [`Claude (${a.email || "account"})`, a.limits?.windowStart])
          : [[provider === "claude" ? "Claude" : "Codex", limits?.windowStart]];
        for (const [name, activity] of rows) {
          if (activity?.result) this.usage.append(el("div", "ag-muted", `${name} window start: ${activity.result}`));
        }
      }
    },
    forkSummarizerButton(provider) {
      const b = el("button", "ag-pill ag-summarizer");
      b.type = "button";
      b.setAttribute("aria-label", `${PROVIDER_LABEL[provider] || provider} summary model`);
      this.forkSummarizers.set(provider, b);
      b.addEventListener("click", () => {
        const saved = prefs().forkSummarizers?.[provider];
        const cur = typeof saved === "string" ? { provider, model: saved } : saved;
        const save = async (model) => {
          try {
            S.config.prefs = await api("PUT", "/prefs", { forkSummarizers: { [provider]: model } });
            this.renderSummarizer();
          } catch (err) { notice(err.message); }
        };
        const items = [{ label: "Use chat's model", checked: !cur, run: () => save(null) }];
        for (const source of [provider, ...PROVIDERS.filter(p => p !== provider && providerAvailable(p))]) {
          items.push({ header: PROVIDER_LABEL[source] || source });
          items.push(...modelMenuItems(source, modelsOf(source), (m) => ({
            label: m.label,
            detail: m.id !== m.label ? m.id : m.description,
            search: `${source} ${m.id}`,
            checked: cur?.provider === source && cur?.model === m.id,
            run: () => save({ provider: source, model: m.id }),
          })));
        }
        openMenu(b, items, { search: true, width: 300, placeholder: "Search models" });
      });
      return b;
    },
    /** The palette's AI search model; picks from every available provider's models. */
    summarizerButton() {
      const b = el("button", "ag-pill ag-summarizer");
      b.type = "button";
      this.summarizer = b;
      b.setAttribute("aria-label", "Main utility agent");
      b.addEventListener("click", () => {
        const cur = prefs().summarizer || {};
        const items = [];
        for (const provider of PROVIDERS) {
          if (!providerAvailable(provider)) continue;
          items.push(...modelMenuItems(provider, modelsOf(provider), (m) => ({
            label: m.label,
            detail: m.id !== m.label ? m.id : m.description,
            search: `${provider} ${PROVIDER_LABEL[provider] || ""} ${m.id}`,
            checked: cur.provider === provider && cur.model === m.id,
            run: async () => {
              try {
                S.config.prefs = await api("PUT", "/prefs", { summarizer: { provider, model: m.id } });
                this.renderSummarizer();
              } catch (err) {
                notice(err.message);
              }
            },
          })));
        }
        openMenu(b, items, { search: true, width: 300, placeholder: "Search models" });
      });
      this.renderSummarizer();
      return b;
    },
    renderSummarizer() {
      // Settings mount before config arrives; provider rows must follow later loads too.
      if (this.forkSummaryRows) {
        for (const [provider, b] of this.forkSummarizers) {
          if (providerAvailable(provider)) continue;
          b.closest(".setting-row").remove();
          this.forkSummarizers.delete(provider);
        }
        for (const provider of PROVIDERS) {
          if (!providerAvailable(provider)) continue;
          const b = this.forkSummarizers.get(provider) || this.forkSummarizerButton(provider);
          const row = b.closest(".setting-row") || settingRow(PROVIDER_LABEL[provider] || provider, b, {
            id: `ag-fork-summarizer-${provider}-label`,
            hint: "Choose a model for summaries of chats using this provider, or use the chat's own model.",
          });
          this.forkSummaryRows.append(row);
        }
      }
      for (const [provider, b] of this.forkSummarizers || []) {
        const saved = prefs().forkSummarizers?.[provider];
        const choice = typeof saved === "string" ? { provider, model: saved } : saved;
        b.replaceChildren(providerIcon(choice?.provider || provider), el("span", null, choice ? modelInfo(choice.provider, choice.model)?.label || choice.model : "Use chat's model"));
      }
      if (!this.summarizer) return;
      const cur = prefs()?.summarizer;
      this.summarizer.replaceChildren();
      if (!cur) return;
      this.summarizer.append(providerIcon(cur.provider), el("span", null, modelInfo(cur.provider, cur.model)?.label || cur.model));
    },
    open() {
      if (!this.categories) return;
      this.renderStatus();
      this.renderCycleModes();
      void this.renderSources();
      void this.renderLogins();
      this.renderSummarizer();
      void window.scribeMemories?.store.load();
      this.categories.open();
      this.renderUsage();
    },
    close() {
      if (!this.isOpen()) return false;
      this.categories.close();
      hideHoverTip();
      return true;
    },
  };

  /* ---------- board.agent: pages that start and continue their own threads ---------- */

  const PAGE_PROMPT_MAX = 20000;
  /** Older pages' mode names, still accepted (#719): code keeps the rung, plan also plans the first message (#721), ask and board are Board. */
  const PAGE_MODES = new Set(["board", "ask", "code", "plan", "readonly"]);
  /**
   * A page-started thread's mode and rung, from scribe.agent.start's approval and older mode. With
   * neither it is Board; code without a rung is Auto review. Same as AgentHost.launchPageThread.
   */
  function pageAccess(data, custom = null) {
    const asked = parseRung(data.approval);
    const legacy = data.mode === "readonly" ? null : data.mode;
    let approval = data.mode === "readonly" ? "readonly" : asked || (legacy && legacy !== "board" && legacy !== "ask" ? "auto" : "board");
    if (legacy === "board" || legacy === "ask") approval = asked === "readonly" ? "readonly" : "board";
    else if (legacy && READ_RUNGS.has(approval) && !asked) approval = "auto";
    if (custom && rungRank(approval) > rungRank(custom.base)) approval = custom.base;
    return { mode: accessMode(approval), approval };
  }
  /** Modes that need a folder. A thread with a folder on any rung needs it approved (agent.workspace): Read-only and Board read files there (#718). */
  const FOLDER_MODES = new Set(["code"]);
  /** board.agent.wait calls by thread id. */
  const pageWaiters = new Map();
  /** When a page last sent to each thread, by the daemon's clock: until the thread has been active since, it is not done with it. */
  const pageSentAt = new Map();

  function ownedBy(tab, t) {
    return Boolean(t && t.scope.kind === "page" && t.scope.ref === tab.id);
  }

  /** Page threads whose live steps a page asked for (board.agent.steps), with a pending push timer. */
  const pageStepWatch = new Map();
  const pageLimitWatch = new Set();

  function pageLimits() {
    return Object.fromEntries(Object.keys(S.config.limits || {}).map((provider) => [provider, planLimits(provider)]));
  }

  function pageLimitsChanged() {
    const open = new Set((app()?.tabs?.() || []).map((tab) => tab.id));
    for (const id of pageLimitWatch) {
      if (!open.has(id)) { pageLimitWatch.delete(id); continue; }
      app()?.postToPage?.(id, { type: "scribe-agent-limits", limits: pageLimits(), spend: S.config.spend || {} });
    }
  }
  /** Pages that called scribe.agent.options(): they get it again when a model is starred or unstarred. */
  const pageOptionsWatch = new Set();

  async function pageOptionsChanged() {
    const open = new Set((app()?.tabs?.() || []).map((tab) => tab.id));
    for (const id of pageOptionsWatch) if (!open.has(id)) pageOptionsWatch.delete(id);
    if (!pageOptionsWatch.size) return;
    const options = await pageOptions();
    for (const id of pageOptionsWatch) app()?.postToPage?.(id, { type: "scribe-agent-options", options });
  }
  const PAGE_STEPS = 4;

  /** The running turn's last few steps, as the collapsed dock shows them: [{ key, kind, text }]. Empty once it stops. */
  function pageSteps(id) {
    const t = S.threads.get(id);
    const detail = S.details.get(id);
    if (!t || t.status !== "running" || !detail) return [];
    const turn = [...detail.turns.values()].find((x) => x.status === "running");
    if (!turn) return [];
    const steps = [];
    for (const item of detail.items) {
      if (item.turnId !== turn.id || item.parentToolId) continue;
      const step = liveStep(item);
      if (step?.text) steps.push({ key: item.id, kind: step.kind, text: String(step.text).slice(0, 220) });
    }
    return steps.slice(-PAGE_STEPS);
  }

  /** Page threads whose reply text a page streams (scribe.agent.onText): { timer, turnId, sent, done }. */
  const pageTextWatch = new Map();
  const PAGE_TEXT_MS = 80;

  /** The reply text of the thread's running turn (else its latest): its own text items, as lastReply joins them. */
  function pageReplyText(id) {
    const detail = S.details.get(id);
    if (!detail) return null;
    const turns = [...detail.turns.values()].sort((a, b) => b.seq - a.seq);
    const turn = turns.find((x) => x.status === "running") || turns[0];
    if (!turn) return null;
    const text = detail.items.filter((it) => it.turnId === turn.id && !it.parentToolId && it.kind === "text").map((it) => it.text || "").join("\n\n");
    return { turnId: turn.id, text, done: turn.status !== "running" };
  }

  function pageTextChanged(id) {
    const watch = pageTextWatch.get(id);
    if (!watch || watch.timer) return;
    watch.timer = setTimeout(() => {
      watch.timer = null;
      if (pageTextWatch.get(id) !== watch) return;
      const t = S.threads.get(id);
      const now = pageReplyText(id);
      if (!now || t?.scope.kind !== "page") return;
      if (now.turnId !== watch.turnId) Object.assign(watch, { turnId: now.turnId, sent: "", done: false });
      if (now.text === watch.sent && now.done === watch.done) return;
      const reset = !now.text.startsWith(watch.sent);
      const delta = reset ? now.text : now.text.slice(watch.sent.length);
      Object.assign(watch, { sent: now.text, done: now.done });
      app()?.postToPage?.(t.scope.ref, { type: "scribe-agent-text", threadId: id, turnId: now.turnId, text: now.text, delta, done: now.done, ...(reset ? { reset } : {}) });
    }, PAGE_TEXT_MS);
  }

  /** Push a watched thread's steps to its page, at most a few times a second while text streams in. */
  function pageStepsChanged(id) {
    pageTextChanged(id);
    if (!pageStepWatch.has(id) || pageStepWatch.get(id)) return;
    pageStepWatch.set(
      id,
      setTimeout(() => {
        if (!pageStepWatch.has(id)) return;
        pageStepWatch.set(id, null);
        const t = S.threads.get(id);
        if (t?.scope.kind === "page") app()?.postToPage?.(t.scope.ref, { type: "scribe-agent-steps", threadId: id, steps: pageSteps(id) });
      }, 250)
    );
  }

  function pageBrief(t) {
    return {
      id: t.id,
      title: t.title,
      status: t.status,
      queued: t.queued || 0,
      activityAt: t.activityAt,
      ...(t.finishedAt ? { finishedAt: t.finishedAt } : {}),
      mode: t.mode,
      provider: t.provider,
      model: t.model,
      effort: t.effort,
      ...(pageFolder(t) ? { cwd: pageFolder(t), approval: t.approval } : {}),
      // As of its last turn, so a board can tell a finished chat whose branch is still unmerged.
      ...(openWorktree(t) ? { worktree: { branch: t.worktree.branch, ahead: t.worktree.ahead || 0, dirty: Boolean(t.worktree.dirty) } } : {}),
      ...(t.usage ? { usage: t.usage } : {}),
      ...(t.noTools ? { tools: false } : {}),
      // While Scribe sees the thread through for the page (start's run option, or watch), and once that ended.
      ...(t.run ? { run: t.run } : {}),
    };
  }

  /** Images a page sends with start or send (the bridge read them as base64): [{ name, mimeType, data }], at most 10. */
  function pageImages(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((img) => img && typeof img === "object" && typeof img.data === "string" && img.data && /^image\//.test(String(img.mimeType || "")))
      .slice(0, 10)
      .map((img) => ({ name: String(img.name || "image").slice(0, 200), mimeType: String(img.mimeType), data: img.data }));
  }

  /** start's run option and watch's settings, as the daemon takes them. */
  function pageRunInput(run) {
    const src = run && typeof run === "object" && !Array.isArray(run) ? run : {};
    return {
      ...(typeof src.tag === "string" ? { tag: src.tag } : {}),
      ...(src.data && typeof src.data === "object" && !Array.isArray(src.data) ? { data: src.data } : {}),
      ...(src.merge === false ? { merge: false } : {}),
      ...(typeof src.resumePrompt === "string" ? { resumePrompt: src.resumePrompt.slice(0, PAGE_PROMPT_MAX) } : {}),
      ...(typeof src.after === "number" && Number.isFinite(src.after) ? { after: src.after } : {}),
    };
  }

  /** The folder a page's thread was approved for: the picked folder, not its worktree. */
  function pageFolder(t) {
    return t.worktree?.home || t.cwd || null;
  }

  /**
   * The latest turn's replies: their text, and the images the agent produced in it (image
   * generation, tool results) as assets of the thread's page, so the page needs no file path (#890).
   */
  async function lastReply(id) {
    const detail = await ensureDetail(id);
    if (!detail) return { reply: "", images: [] };
    const turns = [...detail.turns.values()].sort((a, b) => b.seq - a.seq);
    const turn = turns.find((x) => x.status !== "running") || turns[0];
    if (!turn) return { reply: "", images: [] };
    const own = detail.items.filter((it) => it.turnId === turn.id && !it.parentToolId);
    const reply = own.filter((it) => it.kind === "text").map((it) => it.text).join("\n\n").trim();
    const files = [...new Map(own.filter((it) => it.kind === "images").flatMap((it) => it.images || []).map((f) => [f.id, f])).values()];
    const images = [];
    // An image that could not be saved is named to the page, so it can free space and read the thread again (#986).
    const imageErrors = [];
    for (const file of files.slice(0, 10)) {
      try {
        images.push((await api("POST", `/threads/${encodeURIComponent(id)}/files/${encodeURIComponent(file.id)}/page-asset`)).asset);
      } catch (err) {
        const message = String(err?.message || err);
        imageErrors.push({ name: file.name || "image", error: /^page asset/.test(message) ? "asset_limit" : "save_failed", message });
      }
    }
    return { reply, images, ...(imageErrors.length ? { imageErrors } : {}) };
  }

  /**
   * Show a thread in the sidebar or the floating chat. `reveal` (the user clicked for it) also clears
   * whatever would hide it: an open menu, the sidebar's thread list, and the full window, which shows it instead.
   * Without it (background starts and sends) nothing the user has open is closed.
   */
  function showPageThread(id, where, { reveal = false } = {}) {
    if (CHAT) {
      if (reveal) {
        closeMenu();
        setCurrent(id);
        full.view.setThread(id);
        full.renderList();
        full.view.focus();
      }
      return;
    }
    if (SOLO && where === "sidebar") where = "dock";
    if (reveal) {
      closeMenu();
      setCurrent(id);
      if (S.fullOpen && where === "sidebar") {
        full.view.setThread(id);
        full.renderList();
        full.view.focus();
        return;
      }
    }
    if (where === "sidebar") {
      if (!S.sideOpen) sidebar.setOpen(true);
      sidebar.view.setThread(id);
      if (reveal && sidebar.listOpen) sidebar.toggleList();
    } else if (where === "dock") {
      if (id !== dock.view.threadId) dock.pick(id);
      if (!S.dockShown) dock.setShown(true);
    }
  }

  /** A user's "open thread" click from a page, card, link, toast, or the palette. */
  function openThread(id) {
    const thread = S.threads.get(id);
    if (!thread || thread.archived) return false;
    showPageThread(id, "sidebar", { reveal: true });
    return true;
  }

  window.scribePopout?.onRequest((request) => {
    if (SOLO) return;
    if (request?.type === "open-thread" && typeof request.id === "string") {
      openThread(request.id);
    } else if (request?.type === "chat-return" && request.chat) {
      takeChatBack(request.chat);
    }
  });

  /** The chat as another window can show it: attached files stay in this window's composer. */
  function chatForWindow(view) {
    const content = view.composerContent();
    const shown = Boolean(view.threadId || view.draft);
    return {
      threadId: shown ? view.threadId : S.current && S.threads.has(S.current) ? S.current : null,
      draft: view.threadId || !view.draft ? null : { scope: { ...view.draft.scope }, settings: { ...view.draft.settings } },
      composer: content && (content.text.trim() || content.mentions.length) ? { text: content.text, mentions: content.mentions } : null,
    };
  }

  /** What another window handed over, as giveChat takes it. A thread this window does not know opens a new one. */
  function chatFromWindow(chat) {
    const threadId = typeof chat?.threadId === "string" && S.threads.has(chat.threadId) && !S.threads.get(chat.threadId).archived ? chat.threadId : null;
    return { threadId, draft: threadId ? null : chat?.draft || null, composer: chat?.composer || null };
  }

  /**
   * Move the sidebar or full window chat to a window of its own. The chat closes here; its thread
   * stays in the sidebar for when that is opened again.
   */
  function popOutChat() {
    closeMenu();
    const view = S.fullOpen ? full.view : sidebar.view;
    if (!window.scribePopout.openChat(chatForWindow(view))) {
      notice("The browser blocked the new window. Allow pop-ups for Scribe to open the chat in its own window.");
      return;
    }
    // What was written went along; attached files cannot, and wait here.
    view.input.value = "";
    view.mentions = [];
    view.autosize();
    view.renderContext();
    if (S.fullOpen) {
      const snap = full.view.takeChat();
      fullFrom = null;
      full.close();
      sidebar.view.giveChat(snap);
    }
    if (S.sideOpen) sidebar.setOpen(false);
  }

  /** The chat window: give the chat back to the main window and close. */
  function returnChatToMain() {
    window.scribePopout.request({ type: "chat-return", chat: chatForWindow(full.view) });
    window.scribePopout.focusMain();
    window.scribePopout.closeSelf();
  }

  /** The main window: the chat window's chat comes back to the full window when that is open, else the sidebar. */
  function takeChatBack(chat) {
    const snap = chatFromWindow(chat);
    closeMenu();
    if (snap.threadId) setCurrent(snap.threadId);
    if (S.fullOpen) {
      full.view.giveChat(snap);
      full.renderList();
      full.view.focus();
      return;
    }
    sidebar.view.closeHelper();
    sidebar.view.giveChat(snap);
    if (sidebar.listOpen) sidebar.toggleList();
    sidebar.setOpen(true);
  }

  window.scribePopout?.onTell((message) => {
    if (CHAT && message?.type === "chat" && message.chat) {
      const snap = chatFromWindow(message.chat);
      if (snap.threadId) setCurrent(snap.threadId);
      full.view.giveChat(snap);
      full.renderList();
      full.view.focus();
    }
  });

  /** Palette (`=` prefix) and anything else that wants the same match as the thread-menu search. */
  function searchThreads(query, { limit = 40 } = {}) {
    const q = String(query || "").trim();
    let threads = [...S.threads.values()].filter((t) => !t.archived && !t.temporary);
    // A helper is reached through the thread that started it. A search finds it, named as that thread's helper.
    if (!q) {
      const hidden = hiddenWorkspaceKeys();
      threads = threads.filter((t) => !nestsUnder(t) && !inHiddenWorkspace(t, hidden));
    }
    return rankedThreads(threads, q).slice(0, limit).map(({ thread: t, match }) => {
      const scope = scopeLabel(t.scope);
      const running = t.status === "running" || (t.status === "idle" && t.background);
      const parent = nestsUnder(t) ? S.threads.get(t.helperOf) : null;
      return {
        kind: "thread",
        id: t.id,
        title: parent ? helperName(t) : t.title,
        snippet: match.snippet || (parent ? parent.title : scope.text && scope.text !== "Global" ? scope.text : ""),
        locationLabel: parent ? "Helper" : "Thread",
        location: "thread",
        qualityLabel: running ? "Running" : "",
        open: t.id === S.current,
      };
    });
  }

  function threadTitle(id) {
    const thread = S.threads.get(id);
    return thread && !thread.archived ? thread.title : null;
  }

  /** Tell the page about its thread's status changes, and settle board.agent.wait calls once it is idle. */
  function pageThreadChanged(t, prev) {
    if (t.scope.kind !== "page" || !t.scope.ref) return;
    if (prev && prev.status === t.status && prev.title === t.title && prev.queued === t.queued && JSON.stringify(prev.run || null) === JSON.stringify(t.run || null)) return;
    const settle = t.status === "idle" && !t.queued;
    const send = (last) => app()?.postToPage?.(t.scope.ref, { type: "scribe-agent-event", thread: { ...pageBrief(t), ...(last || {}) } });
    if (!settle) {
      send();
      return;
    }
    void lastReply(t.id).then((last) => {
      send(last);
      for (const waiter of pageWaiters.get(t.id) || []) waiter(last);
      pageWaiters.delete(t.id);
    });
  }

  function waitIdle(id, timeoutMs) {
    return new Promise((resolve) => {
      const list = pageWaiters.get(id) || [];
      const done = (last) => {
        clearTimeout(timer);
        resolve({ ok: true, ...last });
      };
      const timer = setTimeout(() => {
        const rest = (pageWaiters.get(id) || []).filter((w) => w !== done);
        if (rest.length) pageWaiters.set(id, rest);
        else pageWaiters.delete(id);
        resolve({ ok: false, error: "timeout" });
      }, Math.min(Math.max(Number(timeoutMs) || 600000, 1000), 6 * 3600 * 1000));
      list.push(done);
      pageWaiters.set(id, list);
    });
  }

  /**
   * Whether `tab` may start, send, or stop now: agent.chat always, and agent.unattended when the
   * click or key press did not reach the board. scribePermissions asks the user when undecided.
   */
  async function pageMayWrite(tab, activated) {
    const perms = window.scribePermissions;
    if (!perms) return activated ? { ok: true } : { ok: false, error: "no_gesture" };
    const chat = await perms.ensure(tab, { perm: "agent.chat" });
    if (!chat.ok || activated) return chat;
    return perms.ensure(tab, { perm: "agent.unattended" });
  }

  /** Code and Plan threads need their folder approved for the page, at this approval or a looser one. */
  function pageMayUseFolder(tab, folder, approval) {
    const perms = window.scribePermissions;
    if (!perms) return { ok: false, error: "denied", permission: "agent.workspace" };
    return perms.ensure(tab, { perm: "agent.workspace", folder, approval });
  }

  /** What scribe.agent.start can pick from. */
  async function pageOptions() {
    const p = prefs();
    const available = S.config.providers.filter((x) => x.available);
    await Promise.all(
      available
        .filter((x) => !modelsOf(x.id).length)
        .map((x) =>
          api("GET", `/models?provider=${x.id}`)
            .then((data) => {
              if (data.models?.length) S.config.models[x.id] = data.models;
            })
            .catch(() => undefined)
        )
    );
    const provider = providerAvailable(p.provider) ? p.provider : available[0]?.id || null;
    const defaultChoice = provider ? modelChoice(provider, p.models?.[provider] || "default", p) : null;
    const skills = await loadScribeSkills(true);
    return {
      ok: true,
      providers: S.config.providers.map((x) => ({ id: x.id, label: x.label, available: Boolean(x.available) })),
      models: Object.fromEntries(
        available.map((x) => [
          x.id,
          modelsOf(x.id).map((m) => ({
            id: m.id,
            label: m.label,
            efforts: m.efforts || [],
            defaultEffort: m.defaultEffort ?? null,
            params: (m.params || []).map((param) => ({
              id: param.id,
              label: param.label,
              description: param.description || "",
              options: (param.options || []).map((o) => ({ id: o.id, label: o.label })),
              default: param.default || "",
            })),
          })),
        ])
      ),
      // Older pages pick a mode; the rung (approvals) decides now (#719). plan: the first message is a plan turn (#721).
      modes: [
        { id: "board", label: "Board", detail: APPROVALS[1].detail, needsFolder: false },
        { id: "plan", label: "Plan first", detail: "Plan the first message before changing anything", needsFolder: true },
      ],
      // The user's own modes: start a thread in one with customMode; base is its highest rung.
      customModes: customModes().map((m) => ({ id: m.id, label: m.name, detail: m.description || customDetail(m, m.base), base: m.base })),
      // Scribe skills a chat can be given on top of the ones on for every chat (#239).
      skills: skills.filter((k) => !k.missing).map((k) => ({ id: k.id, label: k.name, detail: k.description, enabled: Boolean(k.enabled), builtin: Boolean(k.builtin) })),
      approvals: APPROVALS.map((a) => ({ id: a.id, label: a.label, detail: a.detail, needsFolder: !READ_RUNGS.has(a.id) })),
      defaults: provider
        ? {
            provider,
            model: p.models?.[provider] || "default",
            effort: defaultChoice.effort,
            approval: approvalFor(provider, p),
            web: webMode(p.web),
            fast: defaultChoice.modelParams.fast === "true",
          }
        : null,
      // Starred models as "provider:id", in star order, as the app's model picker lists them first.
      favorites: [...favoriteModels()],
    };
  }

  /** Same provider preference as Kanban board workerDefaults (templates/builtin/kanban.html). */
  const AGENT_ACTION_PROVIDER_PREF = ["cursor", "codex", "claude", "pi"];

  /**
   * Settings passed to pageThreadSettings for a template agent action (triage, break down, …).
   * Without an explicit provider or non-default model, uses fixed economical defaults instead of the
   * user's last chat model (which is often a heavy coding model).
   */
  function agentActionThreadInput(thread) {
    const t = thread && typeof thread === "object" ? thread : {};
    const mode = t.mode || "board";
    const hasOwn = Boolean(t.provider) || Boolean(t.model && t.model !== "default");
    if (hasOwn) return { ...t, mode };
    const available = S.config.providers.filter((p) => p.available).map((p) => p.id);
    const provider = AGENT_ACTION_PROVIDER_PREF.find((id) => available.includes(id)) || available[0];
    if (!provider) return { ...t, mode };
    const out = {
      mode,
      provider,
      model: provider === "cursor" ? "composer-2.5" : "default",
      approval: "auto",
      web: t.web || "off",
      fast: t.fast !== undefined ? t.fast : false,
    };
    if (t.title) out.title = t.title;
    if (t.effort) out.effort = t.effort;
    return out;
  }

  /** The new thread's settings from scribe.agent.start options, or { error }. Unset ones follow the user's defaults. */
  function pageThreadSettings(data) {
    const p = prefs();
    let provider = providerAvailable(p.provider) ? p.provider : S.config.providers.find((x) => x.available)?.id;
    if (data.provider) {
      if (!providerAvailable(data.provider)) return { error: "unknown_provider" };
      provider = data.provider;
    }
    if (!provider) return { error: "no_provider" };
    if (data.mode && !PAGE_MODES.has(data.mode)) return { error: "unknown_mode" };
    if (data.approval && !parseRung(data.approval)) return { error: "unknown_approval" };
    // A custom mode that is gone is refused: starting without its limits would be worse.
    const custom = typeof data.customMode === "string" && data.customMode ? customModes().find((m) => m.id === data.customMode) : null;
    if (data.customMode && !custom) return { error: "unknown_mode" };
    const { mode, approval } = pageAccess(data, custom);
    // The user's model settings only carry over when the page keeps their provider and model.
    const own = Boolean((data.model && data.model !== "default") || data.provider);
    if (data.model && data.model !== "default" && modelsOf(provider).length && !modelInfo(provider, data.model)) return { error: "unknown_model" };
    const model = data.model || (own ? "default" : p.models?.[provider] || "default");
    const efforts = modelInfo(provider, model)?.efforts || [];
    if (data.effort && efforts.length && !efforts.some((e) => e.id === data.effort)) return { error: "unknown_effort" };
    const folderMode = FOLDER_MODES.has(mode);
    const cwd = typeof data.cwd === "string" ? data.cwd.trim() : "";
    if (folderMode && !cwd) return { error: "needs_folder" };
    const modelParams = { ...(own ? {} : modelChoice(provider, model, p).modelParams) };
    if (data.modelParams && typeof data.modelParams === "object" && !Array.isArray(data.modelParams)) {
      for (const [key, value] of Object.entries(data.modelParams)) {
        if (value != null && value !== "") modelParams[key] = String(value);
      }
    }
    if (typeof data.fast === "boolean") modelParams.fast = data.fast ? "true" : "false";
    else if (data.fast === "true" || data.fast === "false") modelParams.fast = data.fast;
    return {
      provider,
      model,
      effort: data.effort || (own ? null : modelChoice(provider, model, p).effort),
      modelParams,
      mode,
      ...(custom ? { customMode: custom.id } : {}),
      approval,
      web: webMode(data.web, custom?.web || webMode(p.web)),
      cwd: cwd || null,
      useWorktree: folderMode && data.worktree === true,
      // The old plan mode: the page's first message is a plan turn (#721).
      ...(data.mode === "plan" ? { planNext: true } : {}),
      ...(data.helpers === true ? { helpersAllowed: true } : {}),
      ...(Array.isArray(data.skills) ? { skills: data.skills.filter((id) => typeof id === "string" && id).slice(0, 100) } : {}),
    };
  }

  /**
   * scribe.agent.send's provider / model / effort: { thread } (the fork, on another provider), {} when
   * nothing changes or the change applied in place, or { error }.
   */
  async function pageSwitchModel(thread, data) {
    const provider = typeof data.provider === "string" && data.provider ? data.provider : thread.provider;
    const model = typeof data.model === "string" && data.model ? data.model : provider === thread.provider ? thread.model : "default";
    const effort = typeof data.effort === "string" && data.effort ? data.effort : undefined;
    if (provider === thread.provider && model === thread.model && (!effort || effort === thread.effort)) return {};
    if (!providerAvailable(provider)) return { error: "unknown_provider" };
    if (model !== "default" && modelsOf(provider).length && !modelInfo(provider, model)) return { error: "unknown_model" };
    const efforts = modelInfo(provider, model)?.efforts || [];
    if (effort && efforts.length && !efforts.some((e) => e.id === effort)) return { error: "unknown_effort" };
    const id = encodeURIComponent(thread.id);
    if (provider === thread.provider) {
      const { thread: next } = await api("PATCH", `/threads/${id}`, { model, ...(effort ? { effort } : {}) });
      if (next) S.threads.set(next.id, next);
      return {};
    }
    // A fork goes on from finished turns only, so wait for the running one.
    if (thread.status === "running") return { error: "busy" };
    const { thread: fork } = await api("POST", `/threads/${id}/fork`, { provider, model });
    let next = fork;
    if (effort) next = (await api("PATCH", `/threads/${encodeURIComponent(fork.id)}`, { effort })).thread || fork;
    S.threads.set(next.id, next);
    S.details.set(next.id, { items: [], byId: new Map(), turns: new Map() });
    return { thread: next };
  }

  /**
   * One scribe.agent call from `tab` (app.js found it from the asking frame, and whether the click
   * or key press reached the board). Pages only see and drive threads that belong to them; the
   * permissions the user gave the page decide what else they may do.
   */
  async function pageRequest(tab, data, { activated = true } = {}) {
    const prompt = typeof data.prompt === "string" ? data.prompt.trim() : "";
    // Before the first thread list arrives every thread looks missing: a page restoring its saved
    // thread as Scribe starts would forget it and start another in a new worktree (#883).
    if (!S.ready) await loadStartupData().catch(() => {});
    if (!S.ready && (data.threadId || data.op === "threads")) return { ok: false, error: "unavailable" };
    const thread = data.threadId ? S.threads.get(data.threadId) : null;
    switch (data.op) {
      case "threads":
        return {
          ok: true,
          threads: [...S.threads.values()]
            .filter((t) => ownedBy(tab, t) && !t.archived)
            .sort((a, b) => b.activityAt - a.activityAt)
            .map(pageBrief),
        };
      case "get":
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        return { ok: true, thread: pageBrief(thread), ...(await lastReply(thread.id)) };
      case "steps":
        // From now on the page also gets the thread's steps as they change (scribe-agent-steps).
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        await ensureDetail(thread.id);
        if (!pageStepWatch.has(thread.id)) pageStepWatch.set(thread.id, null);
        return { ok: true, steps: pageSteps(thread.id) };
      case "text": {
        // From now on the page gets the thread's reply text as it grows (scribe-agent-text). A turn
        // already running starts from nothing, so its first push carries all of its text so far.
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        await ensureDetail(thread.id);
        if (!pageTextWatch.has(thread.id)) {
          const now = pageReplyText(thread.id);
          const done = !now || now.done;
          pageTextWatch.set(thread.id, { timer: null, turnId: now?.turnId || null, sent: done ? now?.text || "" : "", done });
        }
        pageTextChanged(thread.id);
        return { ok: true };
      }
      case "wait": {
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        await ensureDetail(thread.id);
        const now = S.threads.get(thread.id);
        const caughtUp = (now.activityAt || 0) >= (pageSentAt.get(now.id) || 0);
        if (now.status === "idle" && !now.queued && caughtUp) return { ok: true, thread: pageBrief(now), ...(await lastReply(now.id)) };
        const result = await waitIdle(now.id, data.timeoutMs);
        const after = S.threads.get(now.id);
        return after ? { ...result, thread: pageBrief(after) } : { ok: false, error: "not_found" };
      }
      case "show":
        // Only opens it for the user; nothing about the thread goes back to the page.
        if (!activated) return { ok: false, error: "no_gesture" };
        if (!thread || thread.archived) return { ok: false, error: "not_found" };
        showPageThread(thread.id, data.where === "dock" ? "dock" : "sidebar", { reveal: true });
        return { ok: true };
      case "options":
        pageOptionsWatch.add(tab.id);
        return pageOptions();
      case "pickModel": {
        // The app's own picker, opened over the page by a click on it (#732).
        if (!activated) return { ok: false, error: "no_gesture" };
        const r = data.rect || {};
        const rect = { left: Number(r.left) || 0, top: Number(r.top) || 0, width: Number(r.width) || 0, height: Number(r.height) || 0 };
        return pagePickModel(rect, { provider: typeof data.provider === "string" ? data.provider : null, model: typeof data.model === "string" ? data.model : null });
      }
      case "limits":
        pageLimitWatch.add(tab.id);
        return { ok: true, limits: pageLimits(), spend: S.config.spend || {} };
      case "actions":
        // The template's right-click actions, for a page that draws its own menu (#161).
        return {
          ok: true,
          actions: declaredActions(tab, "menu").map((a) => ({
            id: a.id,
            label: a.label,
            ...(a.description ? { description: a.description } : {}),
            ...(a.selection ? { selection: a.selection } : {}),
            context: a.context || [],
          })),
        };
      case "runAction": {
        if (!activated) return { ok: false, error: "no_gesture" };
        const action = declaredActions(tab, "menu").find((a) => a.id === data.action);
        if (!action) return { ok: false, error: "not_found" };
        const context = data.context && typeof data.context === "object" && !Array.isArray(data.context) ? data.context : {};
        if (!hasContext(action, context)) return { ok: false, error: "missing_context" };
        const selection = typeof data.selection === "string" ? data.selection.trim().slice(0, 20000) : "";
        if (action.selection === "required" && !selection) return { ok: false, error: "needs_selection" };
        await runAction(tab, action, { selection: action.selection === "none" ? "" : selection, context });
        return { ok: true };
      }
      case "pickFolder": {
        if (!activated) return { ok: false, error: "no_gesture" };
        const picked = await pickWorkspace(typeof data.initial === "string" ? data.initial : "");
        return picked ? { ok: true, path: picked } : { ok: false, error: "cancelled" };
      }
      case "start": {
        if (!prompt) return { ok: false, error: "empty_prompt" };
        if (prompt.length > PAGE_PROMPT_MAX) return { ok: false, error: "prompt_too_long" };
        // tools: false is a one-off chat with no tools at all (#729): Read-only, no folder, web off.
        const noTools = data.tools === false;
        const settings = pageThreadSettings(noTools ? { ...data, mode: undefined, approval: "readonly", customMode: undefined, cwd: undefined, worktree: false, web: "off", helpers: false } : data);
        if (settings.error) return { ok: false, error: settings.error };
        const may = await pageMayWrite(tab, activated);
        if (!may.ok) return may;
        if (settings.cwd) {
          const folder = await pageMayUseFolder(tab, settings.cwd, settings.approval);
          if (!folder.ok) return folder;
        }
        const title = typeof data.title === "string" && data.title.trim() ? data.title.trim().slice(0, 120) : undefined;
        // Threads a page starts (board workers) leave the user's chat defaults alone.
        const { thread: created } = await api("POST", "/threads", {
          ...settings,
          remember: false,
          scope: { kind: "page", ref: tab.id },
          ...(title ? { title } : {}),
          ...(noTools ? { noTools: true } : {}),
          // A throwaway chat (#970): out of the thread lists, gone on delete or restart.
          ...(data.temporary === true ? { temporary: true } : {}),
        });
        S.threads.set(created.id, created);
        S.details.set(created.id, { items: [], byId: new Map(), turns: new Map() });
        if (data.run) {
          // Handed over before its first message, so Scribe sees its first turn through.
          const { thread: watched } = await api("POST", `/threads/${encodeURIComponent(created.id)}/run`, pageRunInput(data.run));
          if (watched) S.threads.set(created.id, watched);
        }
        pageSentAt.set(created.id, Date.now());
        const sent = await api("POST", `/threads/${encodeURIComponent(created.id)}/messages`, { text: prompt, from: "page", images: pageImages(data.images), ...(data.cardContext != null ? { cardContext: data.cardContext } : {}) });
        if (sent.at) pageSentAt.set(created.id, sent.at);
        showPageThread(created.id, data.show, { reveal: activated });
        return { ok: true, threadId: created.id, queued: Boolean(sent.queued) };
      }
      case "send": {
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        if (!prompt) return { ok: false, error: "empty_prompt" };
        if (prompt.length > PAGE_PROMPT_MAX) return { ok: false, error: "prompt_too_long" };
        const may = await pageMayWrite(tab, activated);
        if (!may.ok) return may;
        if (pageFolder(thread)) {
          const folder = await pageMayUseFolder(tab, pageFolder(thread), thread.approval);
          if (!folder.ok) return folder;
        }
        // A model the page picked since: the same provider switches in place; another provider
        // goes on in a fork, which keeps the history and shares the open worktree (#960).
        const switched = await pageSwitchModel(thread, data);
        if (switched.error) return { ok: false, error: switched.error };
        const target = switched.thread || thread;
        await ensureDetail(target.id);
        pageSentAt.set(target.id, Date.now());
        // steer: into the running turn when the provider can take it, as card comments go (#1000).
        const steer = data.steer === true;
        const sent = await api("POST", `/threads/${encodeURIComponent(target.id)}/messages`, { text: prompt, from: "page", images: pageImages(data.images), ...(steer ? { steer: true } : {}) });
        if (sent.at) pageSentAt.set(target.id, sent.at);
        showPageThread(target.id, data.show, { reveal: activated });
        const steered = Boolean(sent.steered);
        return { ok: true, queued: Boolean(sent.queued) && !steered, ...(steer ? { steered } : {}), ...(target.id !== thread.id ? { threadId: target.id, forked: true } : {}) };
      }
      case "card": {
        // A card comment for the thread working on the card (steered into its turn, or queued), or
        // Continue for the one that worked on it. The thread may be any of the user's (one that
        // claimed the card from its own chat), so other pages' threads need the click; the daemon
        // words the message, so it reads as the board's, not the user's in the chat.
        if (!thread || thread.archived) return { ok: false, error: "not_found" };
        const num = Number(data.card);
        if (!Number.isInteger(num) || num < 1) return { ok: false, error: "bad_card" };
        const resume = data.resume === true;
        if (!resume && !prompt) return { ok: false, error: "empty_prompt" };
        if (prompt.length > PAGE_PROMPT_MAX) return { ok: false, error: "prompt_too_long" };
        const own = ownedBy(tab, thread);
        if (!own && !activated) return { ok: false, error: "no_gesture" };
        const may = await pageMayWrite(tab, activated);
        if (!may.ok) return may;
        if (own && pageFolder(thread)) {
          const folder = await pageMayUseFolder(tab, pageFolder(thread), thread.approval);
          if (!folder.ok) return folder;
        }
        await ensureDetail(thread.id);
        const title = typeof data.title === "string" ? data.title.trim().slice(0, 200) : "";
        const sent = await api("POST", `/threads/${encodeURIComponent(thread.id)}/card-message`, {
          num,
          text: resume ? "" : prompt,
          resume,
          title,
          board: tab.title || "Kanban board",
          boardKey: tab.key || "",
        });
        if (sent.delivered && own) pageSentAt.set(thread.id, sent.at || Date.now());
        return { ok: true, delivered: sent.delivered || null };
      }
      case "delete": {
        // One of the page's own threads, e.g. a one-off chat whose reply it has read. Its turn stops first.
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        await api("DELETE", `/threads/${encodeURIComponent(thread.id)}`);
        return { ok: true };
      }
      case "watch": {
        // Hand a thread of the page's to Scribe to see through: limit waits, resumes, merges (#285).
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        const may = await pageMayWrite(tab, activated);
        if (!may.ok) return may;
        if (pageFolder(thread)) {
          const folder = await pageMayUseFolder(tab, pageFolder(thread), thread.approval);
          if (!folder.ok) return folder;
        }
        const { thread: watched } = await api("POST", `/threads/${encodeURIComponent(thread.id)}/run`, pageRunInput(data.run));
        if (watched) S.threads.set(watched.id, watched);
        return { ok: true, thread: pageBrief(watched || thread) };
      }
      case "allow": {
        // What Scribe needs to start the page's agents on its own (a Kanban board's workers): asked after a click.
        if (!activated) return { ok: false, error: "no_gesture" };
        const may = await pageMayWrite(tab, false);
        if (!may.ok) return may;
        const cwd = typeof data.cwd === "string" ? data.cwd.trim() : "";
        const { mode, approval } = pageAccess(data);
        if (FOLDER_MODES.has(mode) && !cwd) return { ok: false, error: "needs_folder" };
        if (cwd) {
          const folder = await pageMayUseFolder(tab, cwd, approval);
          if (!folder.ok) return folder;
        }
        return { ok: true };
      }
      case "release": {
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        const { thread: released } = await api("DELETE", `/threads/${encodeURIComponent(thread.id)}/run`);
        if (released) S.threads.set(released.id, released);
        return { ok: true };
      }
      case "stop": {
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        const may = await pageMayWrite(tab, activated);
        if (!may.ok) return may;
        await api("POST", `/threads/${encodeURIComponent(thread.id)}/cancel`);
        return { ok: true };
      }
      case "merge": {
        if (!ownedBy(tab, thread)) return { ok: false, error: "not_found" };
        if (!openWorktree(thread)) return { ok: true, merged: false, message: "The thread has no open worktree." };
        if (thread.status !== "idle") return { ok: false, error: "busy" };
        const may = await pageMayWrite(tab, activated);
        if (!may.ok) return may;
        const folder = await pageMayUseFolder(tab, pageFolder(thread), thread.approval);
        if (!folder.ok) return folder;
        try {
          const res = await api("POST", `/threads/${encodeURIComponent(thread.id)}/worktree`, { action: "merge" });
          return { ok: true, merged: true, message: res.message };
        } catch (err) {
          return { ok: false, error: "merge_failed", message: String(err?.message || err) };
        }
      }
      default:
        return { ok: false, error: "unknown_op" };
    }
  }

  /* ---------- focus return ---------- */

  /**
   * Where the focus was before a chat took it (#829). Closing the floating chat or the sidebar puts it back,
   * into a page's own field too: the page frame refocuses what it had (http.ts, scribe-refocus).
   */
  const focusBack = {
    target: null,
    owns(node) {
      return dock.owns(node) || Boolean(sidebar.pane?.contains(node)) || Boolean(full.root?.contains(node));
    },
    note(node) {
      if (node instanceof Element && node !== document.body && !this.owns(node)) this.target = node;
    },
    restore() {
      const target = this.target;
      const at = document.activeElement;
      // The user has moved on to something outside the chats: leave the focus there.
      if (at && at !== document.body && !this.owns(at)) return;
      if (!target?.isConnected || target.closest("[inert]") || target.checkVisibility?.() === false) return;
      target.focus({ preventScroll: true });
      if (target.tagName === "IFRAME") target.contentWindow?.postMessage({ type: "scribe-refocus" }, "*");
    },
  };
  document.addEventListener("focusin", (event) => focusBack.note(event.target), true);
  // Focus moving into a page frame doesn't always fire focusin on the iframe here; the window's blur does.
  window.addEventListener("blur", () => setTimeout(() => focusBack.note(document.activeElement)));

  /* ---------- keys ---------- */

  function shortcut(action) {
    if (document.querySelector("dialog[open]")) return false;
    // Opening chat is global; actions on its contents require focus in that chat.
    if (!["side", "dock", "full"].includes(action) && !focusedChat()) return false;
    if (action === "side" && SOLO) action = "dock";
    if (action === "side") {
      if (S.fullOpen) leaveFull("side");
      else sidebar.setOpen(!S.sideOpen);
    } else if (action === "dock") {
      if (S.dockShown && document.activeElement !== dock.view.input) {
        dock.view.focus();
        return true;
      }
      dock.setShown(!S.dockShown);
    } else if (action === "full") {
      if (S.fullOpen) leaveFull();
      else enterFull(SOLO || dockFocused() ? "dock" : "side");
    } else if (action === "model") {
      void cycleModel();
    } else if (action === "effort") {
      void cycleEffort();
    } else if (action === "mode") {
      void cycleMode();
    } else if (action === "workspace") {
      void cycleWorkspace();
    } else if (action === "scope") {
      void cycleScope();
    } else if (action === "threads") {
      openThreads();
    } else if (action === "new") {
      newThread();
    } else if (action === "up") {
      chatUp();
    } else if (action === "down") {
      chatDown();
    }
    return true;
  }

  function focusedChat() {
    const active = document.activeElement;
    if (S.fullOpen) return full.root?.contains(active) ? "full" : null;
    if (dockFocused()) return "dock";
    if (sideFocused()) return "side";
    // The floating thread picker is mounted on body, outside the chat root.
    if (S.dockShown && openMenuAnchor === dock.titleBtn && openMenuEl?.contains(active)) return "dock";
    return null;
  }

  function dockFocused() {
    return S.dockShown && Boolean(dock.root?.contains(document.activeElement));
  }

  function sideFocused() {
    return S.sideOpen && Boolean(sidebar.pane?.contains(document.activeElement));
  }

  /** The chat a thread shortcut acts on: the full window, the focused (or only) floating chat, else the sidebar, opened if needed. */
  function shortcutChat() {
    const focused = focusedChat();
    if (focused) return focused;
    if (S.fullOpen) return "full";
    if (SOLO && !S.dockShown) dock.setShown(true);
    if (S.dockShown && (dockFocused() || !S.sideOpen)) return "dock";
    if (!S.sideOpen) sidebar.setOpen(true);
    return "side";
  }

  /** Where Ctrl+Down goes back to from the full window. */
  let fullFrom = null;

  function enterFull(from) {
    fullFrom = from;
    const view = from === "dock" ? dock.view : sidebar.view;
    // The chat moves over as it is (its thread or its unsent new thread, and the composer);
    // only a chat that has shown nothing yet opens the current thread.
    const snap = view.threadId || view.draft ? view.takeChat() : { threadId: S.current && S.threads.has(S.current) ? S.current : null, draft: null, composer: null };
    full.open(snap);
  }

  /**
   * Close the full window into the chat it was opened from (the floating chat, else the sidebar), taking the chat along.
   * Pass "side" to land in the sidebar even if it was closed (Ctrl+L). Leaving fullscreen itself does not open it.
   */
  /** A space switch is a change of view: dialogs (a diff) and the full-window chat close, as Esc would (#68). */
  function leaveForSpace() {
    for (const close of [...modalStack].reverse()) close();
    if (S.fullOpen) leaveFull();
  }

  function leaveFull(to) {
    // The chat window is nothing but the full window.
    if (CHAT) return;
    const dest = to ?? fullFrom;
    const snap = full.view.takeChat();
    fullFrom = null;
    full.close();
    if (dest === "dock" && S.dockShown) {
      dock.view.giveChat(snap);
      dock.view.focus();
      return;
    }
    sidebar.view.giveChat(snap);
    if (snap.threadId) setCurrent(snap.threadId);
    if (to === "side" && !S.sideOpen) sidebar.setOpen(true);
    if (S.sideOpen) setTimeout(() => sidebar.view.focus(), 60);
  }

  /** Ctrl+Up: a collapsed floating chat expands; an expanded one, or the sidebar, goes full window. */
  function chatUp() {
    if (S.fullOpen) return;
    if (dockFocused()) {
      if (!S.dockExpanded) dock.setExpanded(true);
      else enterFull("dock");
    } else if (sideFocused()) {
      enterFull("side");
    }
  }

  /** Ctrl+Down: the full window goes back where it came from; an expanded floating chat collapses; a collapsed one hides. */
  function chatDown() {
    if (S.fullOpen) leaveFull();
    else if (dockFocused() && S.dockExpanded) dock.setExpanded(false);
    else if (dockFocused()) dock.setShown(false);
  }

  /** Ctrl+J: open the thread picker of the chat in use; a second press closes it and gives the focus back to the input. */
  function openThreads() {
    // The floating chat's menu takes the focus out of the dock, so check for it before picking a chat.
    if (openMenuEl && openMenuAnchor === dock.titleBtn) {
      closeMenu();
      dock.view.focus();
      return;
    }
    const where = shortcutChat();
    if (where === "full") {
      const search = full.list.querySelector("input[type=search]");
      if (search && document.activeElement === search) full.view.focus();
      else search?.focus();
    } else if (where === "dock") {
      dock.threadMenu(dock.titleBtn);
    } else if (sidebar.listOpen) {
      sidebar.toggleList();
      sidebar.view.focus();
    } else {
      sidebar.toggleList();
      setTimeout(() => sidebar.listEl.querySelector("input[type=search]")?.focus(), 0);
    }
  }

  /** Provider, model, mode, approval, workspace — whatever the current chat is using. */
  function inheritSettings(view) {
    const s = view.settings();
    return {
      provider: s.provider,
      model: s.model,
      effort: s.effort ?? null,
      modelParams: { ...(s.modelParams || {}) },
      mode: s.mode,
      customMode: s.custom?.id ?? null,
      approval: s.approval,
      web: webMode(s.web),
      skills: [...(s.skills || [])],
      cwd: homeDir(s),
      useWorktree: Boolean(s.useWorktree),
    };
  }

  function newThread(fromView, resetSettings = false, moveComposer = true) {
    const where = fromView ? (fromView.variant === "full" ? "full" : fromView.variant === "dock" ? "dock" : "side") : shortcutChat();
    const view = fromView || (where === "dock" ? dock.view : where === "full" ? full.view : sidebar.view);
    const cur = resetSettings ? null : view.settings();
    const scope = resetSettings ? defaultScope() : { kind: cur.scope.kind, ref: cur.scope.ref };
    const settings = resetSettings ? {} : inheritSettings(view);
    if (where === "dock") {
      if (scope.kind === "page") setDockPick(scope.ref, null);
      view.startDraft(scope, settings, moveComposer);
      dock.renderTitle();
    } else if (where === "full") {
      view.startDraft(scope, settings);
      full.renderList();
    } else {
      if (sidebar.listOpen) sidebar.toggleList();
      view.startDraft(scope, settings);
    }
    notice("New thread");
  }

  async function cycleMode() {
    const view = targetView();
    await settleWheel(view, "mode");
    const s = view.settings();
    const approval = wheelValue(view, "mode", null)?.id || s.approval;
    const disabled = prefs().disabledModes || [];
    // Up to a custom mode's highest rung.
    const rungs = APPROVALS.filter((a) => rungRank(a.id) <= rungRank(s.custom?.max || "full"));
    const at = rungs.findIndex((a) => a.id === approval);
    let next;
    for (let offset = 1; offset <= rungs.length; offset += 1) {
      const rung = rungs[(at + offset) % rungs.length];
      if (!disabled.includes(rung.id)) {
        next = rung;
        break;
      }
    }
    if (!next) {
      notice("No rungs enabled for cycling. Choose them in Agent settings.");
      return;
    }
    if (next.id === approval) return;
    // The wheel shows the rungs the shortcut visits, and the current one.
    const shownRungs = rungs.filter((r) => !disabled.includes(r.id) || r.id === approval);
    const rungText = (r) => (s.custom ? `${s.custom.name} · ${r.label}` : r.label);
    const render = (r) => ({ cls: `ap-${r.id}`, nodes: [icon("shield"), el("span", null, rungText(r))] });
    const shown = await stepWheel(view, "mode", {
      items: shownRungs, from: shownRungs.findIndex((r) => r.id === approval), to: shownRungs.indexOf(next), render,
      apply: (r) => view.updateSettings({ approval: r.id, mode: accessMode(r.id) }),
    });
    if (!shown) notice(`Access: ${next.label}`);
  }

  /** Known folders in a stable order: cycling changes thread counts and recent-workspace order. */
  function workspaceCycleList(current) {
    const dirs = [];
    const seen = new Set();
    const add = (dir) => {
      if (!dir) return;
      const key = dirKey(dir);
      if (seen.has(key)) return;
      seen.add(key);
      dirs.push(dir);
    };
    for (const { path: dir } of threadWorkspaces()) add(dir);
    for (const dir of prefs().recentWorkspaces || []) add(dir);
    add(current);
    return dirs.sort((a, b) => dirKey(a).localeCompare(dirKey(b)));
  }

  async function cycleWorkspace() {
    const view = targetView();
    await settleWheel(view, "workspace");
    const current = wheelValue(view, "workspace", view.settings().cwd || null);
    const dirs = workspaceCycleList(current);
    const list = [...dirs, null];
    if (list.length < 2) {
      notice("No workspaces to cycle");
      return;
    }
    const at = current ? list.findIndex((dir) => dir && dirKey(dir) === dirKey(current)) : list.length - 1;
    const nextAt = (Math.max(at, 0) + 1) % list.length;
    const next = list[nextAt];
    const s = view.settings();
    // Only the workspace turns. With a Scribe scope and no workspace yet, the chip shows only the scope: the rows sit after it.
    const shown = await stepWheel(view, "workspace", {
      items: list, from: Math.max(at, 0), to: nextAt,
      render: (dir) => ({ nodes: dir ? [icon("box"), el("span", null, R.basename(dir) || dir)] : [icon("close"), el("span", null, "None")] }),
      apply: (dir) => view.setWorkspace(dir),
      beside: (node) => s.scope.kind !== "workspace" && !node.classList.contains("ag-scope-dir"),
    });
    if (!shown) notice(next ? `Workspace: ${R.basename(next) || next}` : "Workspace: None");
  }

  /** Scribe access options the scope menu would offer for this chat, in that order. */
  function scopeCycleList(view) {
    const s = view.settings();
    const tab = activeTab();
    const list = [];
    const add = (scope) => {
      if (!scope || list.some((item) => sameScope(item, scope))) return;
      list.push(scope);
    };
    if (tab) add({ kind: "page", ref: tab.id });
    if (tab?.folderId) add({ kind: "folder", ref: tab.folderId });
    if (s.scope.kind === "page" || s.scope.kind === "folder") add({ ...s.scope });
    add({ kind: "global", ref: null });
    add({ kind: "workspace", ref: s.cwd || null });
    return list;
  }

  async function cycleScope() {
    const view = targetView();
    await settleWheel(view, "scope");
    const s = view.settings();
    const currentScope = wheelValue(view, "scope", s.scope);
    const list = scopeCycleList(view);
    if (list.length < 2) {
      notice("No other Scribe access to cycle");
      return;
    }
    let at = list.findIndex((scope) => sameScope(scope, currentScope));
    if (at < 0 && currentScope.kind === "workspace") at = list.findIndex((scope) => scope.kind === "workspace");
    const nextAt = (Math.max(at, 0) + 1) % list.length;
    const next = list[nextAt];
    // Only the Scribe part turns: over its part of the chip, or the whole chip when that shows only the workspace.
    const shown = await stepWheel(view, "scope", {
      items: list, from: Math.max(at, 0), to: nextAt,
      render: (scope) => {
        const sc = scope.kind === "workspace" ? { icon: "close", text: "None" } : scopeLabel(scope);
        return { nodes: [icon(sc.icon), el("span", null, sc.text)] };
      },
      apply: (scope) => view.setScope(scope),
    });
    if (!shown) notice(`Scribe: ${next.kind === "workspace" ? "None" : scopeLabel(next).text}`);
  }

  function escape() {
    // Small dialogs (a memory, a hook rule) open over the settings dialogs, so they close first.
    if (modalStack.length && (allowlists.isOpen() || agentSettings.isOpen())) {
      modalStack[modalStack.length - 1]();
      return true;
    }
    if (allowlists.close()) return true;
    if (agentSettings.close()) return true;
    if (openMenuEl) {
      const fromDock = openMenuAnchor === dock.titleBtn;
      closeMenu();
      if (fromDock) dock.view.focus();
      return true;
    }
    if (sidebar.listOpen && sideFocused()) {
      sidebar.toggleList();
      sidebar.view.focus();
      return true;
    }
    if (modalStack.length) {
      modalStack[modalStack.length - 1]();
      return true;
    }
    const where = focusedChat();
    if (!where && help.escape()) return true;
    const view = where === "full" ? full.view : where === "dock" ? dock.view : where === "side" ? sidebar.view : null;
    const helperOwner = view?.helperView?.visible() ? view : null;
    if (helperOwner) {
      helperOwner.closeHelper();
      return true;
    }
    if (S.fullOpen && where === "full") {
      if (CHAT) return false;
      leaveFull();
      return true;
    }
    if (where === "dock") {
      if (S.dockExpanded) dock.setExpanded(false);
      else dock.setShown(false);
      return true;
    }
    return false;
  }

  const CHAT_KEY_ACTIONS = window.scribeKeymap.actions().map((a) => a.id).filter((id) => id.startsWith("agent-") && id !== "agent-settings");
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || !window.scribeKeymap.maybe(event)) return;
    const run = (action) => { if (shortcut(action)) event.preventDefault(); };
    // Remappable chat keys (#1022); the arrows stay fixed for moving between chat panes.
    const action = window.scribeKeymap.match(event, CHAT_KEY_ACTIONS);
    if (action) {
      run(action.slice("agent-".length));
      return;
    }
    if (event.key === "F3" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const view = findView();
      if (view?.findOpen()) {
        event.preventDefault();
        view.findStep(event.shiftKey ? -1 : 1);
      }
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if ((event.code === "KeyF" || String(event.key || "").toLowerCase() === "f") && !event.shiftKey) {
      const view = findView();
      if (view?.thread() && view.openFind()) event.preventDefault();
      return;
    }
    if (event.key === "ArrowUp" && !event.shiftKey && (dockFocused() || sideFocused())) {
      run("up");
    } else if (event.key === "ArrowDown" && !event.shiftKey && (S.fullOpen || dockFocused())) {
      run("down");
    }
  });

  /* ---------- template agent actions (#152) ---------- */

  /** The page's template actions offered at `place` (menu, palette, slash). */
  function pageActions(tab, place, context = null) {
    return declaredActions(tab, place).filter((a) => hasContext(a, context));
  }

  function declaredActions(tab, place) {
    const actions = (tab && app()?.templateActions?.(tab)) || [];
    return actions.filter((a) => a && a.id && a.prompt && (a.where || []).includes(place));
  }

  /** An action with page-supplied placeholders (#161) is offered only where the page supplies them all. */
  function hasContext(action, context) {
    return (action.context || []).every((name) => context && String(context[name] ?? "").trim());
  }

  /** The values a page supplied for an action's declared context names; anything else is dropped. */
  function contextValues(action, context) {
    const out = {};
    for (const name of action.context || []) {
      const value = context?.[name];
      if (typeof value === "string" || typeof value === "number") out[name] = String(value).trim().slice(0, 2000);
    }
    return out;
  }

  /** Fill in an action's prompt or title; the same rules as renderAgentActionText in src/templates.ts. */
  function actionText(source, values) {
    const sections = /\{\{\s*#\s*([a-zA-Z_.]+)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\1\s*\}\}/g;
    let text = String(source || "");
    for (let pass = 0; pass < 4; pass += 1) {
      const next = text.replace(sections, (_m, name, inner) => ((values[name] ?? "").trim() ? inner : ""));
      if (next === text) break;
      text = next;
    }
    return text.replace(/\{\{\s*([#/]?)\s*([a-zA-Z_.]+)\s*\}\}/g, (_m, mark, name) => (mark ? "" : values[name] ?? "")).trim();
  }

  /** The chat an action from the page menu or palette goes to: the one the user has open, else the floating chat. */
  function actionView() {
    if (S.fullOpen) return full.view;
    if (S.sideOpen && !S.dockShown) return sidebar.view;
    if (!S.dockShown) dock.setShown(true);
    return dock.view;
  }

  function showInView(view, id) {
    if (view === full.view) {
      setCurrent(id);
      full.view.setThread(id);
      full.renderList();
    } else if (view === sidebar.view) {
      if (!S.sideOpen) sidebar.setOpen(true);
      sidebar.view.setThread(id);
    } else {
      if (id !== dock.view.threadId) dock.pick(id);
      if (!S.dockShown) dock.setShown(true);
    }
  }

  /**
   * Run a template action on `tab`: a new thread on the page with the action's settings, or with run: "chat",
   * a message in the chat at hand. `view` is the chat it was typed in (slash menu).
   */
  async function runAction(tab, action, { selection = "", input = "", context = null, view = null } = {}) {
    if (!tab || !action) return;
    const values = {
      ...contextValues(action, context),
      selection: String(selection || "").trim(),
      input: String(input || "").trim(),
      "page.title": tab.title || "",
      "page.key": tab.key || "",
    };
    const prompt = actionText(action.prompt, values).slice(0, PAGE_PROMPT_MAX);
    if (!prompt) return;
    // A selection the prompt does not quote still goes along, as a chip.
    const chips =
      values.selection && !/\{\{\s*selection\s*\}\}/.test(action.prompt)
        ? [{ kind: "selection", text: values.selection, source: `"${tab.title}" (key: ${tab.key})` }]
        : [];
    const target = view || actionView();
    if (action.run === "chat") {
      const draft = target.input.value;
      target.mentions.push(...chips);
      if (!target.pageInThread(tab) && !target.mentions.some((c) => c.kind === "page" && c.id === tab.id)) {
        target.mentions.push({ kind: "page", id: tab.id, key: tab.key, title: tab.title });
      }
      target.input.value = prompt;
      await target.send();
      if (draft && !target.input.value) {
        target.input.value = draft;
        target.autosize();
      }
      return;
    }
    const settings = pageThreadSettings(agentActionThreadInput(action.thread));
    if (settings.error) {
      notice(`${action.label}: ${settings.error.replace(/_/g, " ")}`);
      return;
    }
    const title = (action.thread?.title ? actionText(action.thread.title, values) : "") || action.label;
    try {
      const { thread } = await api("POST", "/threads", { ...settings, remember: false, scope: { kind: "page", ref: tab.id }, title: title.slice(0, 120) });
      S.threads.set(thread.id, thread);
      S.details.set(thread.id, { items: [], byId: new Map(), turns: new Map() });
      showInView(target, thread.id);
      await api("POST", `/threads/${encodeURIComponent(thread.id)}/messages`, { text: prompt, context: chips });
    } catch (err) {
      notice(`${action.label}: ${err.message}`);
    }
  }

  /**
   * Ask about a page: attach a selection from it (or the page itself, with no text) to a chat and focus
   * its input. target "dock" or "side" picks that chat (Ctrl+K / Ctrl+L); otherwise the open one.
   */
  function ask(text, tab, target) {
    if (!tab) return;
    let view;
    if (S.fullOpen) {
      view = full.view;
    } else if (!SOLO && (target === "side" || (!target && S.sideOpen && !S.dockShown))) {
      if (!S.sideOpen) sidebar.setOpen(true);
      view = sidebar.view;
    } else {
      if (!S.dockShown) dock.setShown(true);
      view = dock.view;
    }
    const chip = text
      ? { kind: "selection", text, source: `"${tab.title}" (key: ${tab.key})` }
      : { kind: "page", id: tab.id, key: tab.key, title: tab.title };
    const same = (c) => c.kind === chip.kind && (chip.kind === "page" ? c.id === chip.id : c.text === chip.text);
    const shownAlready = chip.kind === "page" && view.pageInThread(tab);
    if (!shownAlready && !view.mentions.some(same)) view.mentions.push(chip);
    view.renderContext();
    setTimeout(() => view.focus(), 70);
  }

  /** A workspace shortcut starts with saved defaults, without inheriting the current thread's settings. */
  function openWorkspace(dir) {
    if (S.fullOpen) leaveFull();
    const tab = activeTab();
    if (tab) setDockPick(tab.id, null);
    dock.view.startDraft({ kind: "global", ref: null }, { cwd: dir });
    dock.setShown(true);
    dock.view.focus();
  }

  /** A new thread with this text in its composer, not sent yet (the palette's "Ask in chat", #245). */
  function askInChat(text) {
    let view;
    if (S.fullOpen) {
      view = full.view;
    } else if (S.sideOpen && !S.dockShown) {
      view = sidebar.view;
    } else {
      if (!S.dockShown) dock.setShown(true);
      view = dock.view;
    }
    newThread(view, false, false);
    view.fillComposer({ text });
    setTimeout(() => view.focus(), 70);
  }

  /* ---------- Help (#962) ---------- */

  /**
   * Help: a question field over the page area, with the agent's latest answer under it. The answer is
   * drawn once the turn is done, then animated in. Its thread is a help thread (host.ts createHelpThread):
   * Read-only, left out of the thread lists, and deleted when the panel closes, after HELP_IDLE_MS
   * without a question, or when the daemon starts.
   */
  const HELP_IDLE_MS = 12 * 60 * 60 * 1000;
  const HELP_MODEL_KEY = "scribe.agent.helpModel";
  /** "on" when Help may search and fetch the web (#1019); off by default, so answers come from Scribe's own guide. */
  const HELP_WEB_KEY = "scribe.agent.helpWeb";
  /** Previous results, newest first: { q, at, items }. Kept after the thread is gone, so a question needn't be asked twice. */
  const HELP_HISTORY_KEY = "scribe.agent.helpHistory";
  const HELP_HISTORY_MAX = 40;
  const HELP_EXAMPLES = [
    "List the keyboard shortcuts",
    "Change the theme",
    "How do Kanban workers pick up cards?",
    "What do the access levels mean?",
    "Import my MCP servers from Claude Code",
    "How do spaces differ from folders?",
  ];
  /** Answer items the panel shows; tool steps and reasoning stay out of a help result. */
  const HELP_KINDS = new Set(["text", "settings", "component", "images", "notice"]);
  /** The status line names what the agent is doing in plain words, never a tool name or its thinking (#1014). */
  const HELP_STEPS = [
    [/library_search|library_folders|page_list/, "Rummaging through pages"],
    [/page_read|page_grep|page_state/, "Reading pages"],
    [/scribe_docs|skill_read|harness_docs|plugin_guide|plugin_list|template_/, "Reading up on it"],
    [/settings_/, "Finding the setting"],
    [/thread_list|thread_read/, "Looking through chats"],
    [/web|fetch/i, "Searching the web"],
  ];

  function helpStep(item) {
    if (item.kind === "reasoning") return "Thinking it over";
    if (item.kind === "text") return "Writing it up";
    if (item.kind !== "tool") return null;
    const name = `${item.name || ""} ${item.title || ""}`;
    const hit = HELP_STEPS.find(([re]) => re.test(name));
    if (hit) return hit[1];
    if (item.tool === "read" || item.tool === "search") return "Looking through files";
    return "Checking things";
  }

  /**
   * What the agent did for an answer, in plain words (#1019): its searches with what it searched for, and
   * counts of what it read. "Searched pages for “themes”, read 2 pages and the Scribe guide".
   */
  function helpSummary(items) {
    const searches = [];
    const reads = { page: 0, file: 0, chat: 0, web: 0, docs: false };
    const quote = (q) => (typeof q === "string" && q.trim() ? `“${q.trim().length > 40 ? `${q.trim().slice(0, 39)}…` : q.trim()}”` : "");
    const search = (what, q) => {
      const line = q ? `${what} for ${q}` : what;
      if (!searches.includes(line)) searches.push(line);
    };
    for (const it of items) {
      if (it.kind !== "tool" || it.parentToolId) continue;
      const name = it.name || "";
      const input = it.input && typeof it.input === "object" ? it.input : {};
      const q = quote(input.query ?? input.q ?? input.pattern);
      if (/library_search|page_list/.test(name)) search("searched pages", q);
      else if (/page_read|page_grep|page_state/.test(name)) reads.page++;
      else if (/settings_find/.test(name)) search("looked up settings", q);
      else if (/scribe_docs|skill_read|harness_docs|plugin_guide|template_/.test(name)) reads.docs = true;
      else if (/thread_list/.test(name)) search("searched chats", q);
      else if (/thread_read/.test(name)) reads.chat++;
      else if (/web_?search/i.test(name)) search("searched the web", q);
      else if (/fetch/i.test(name)) reads.web++;
      else if (it.tool === "search") search("searched files", q);
      else if (it.tool === "read") reads.file++;
    }
    const n = (count, one, many) => `${count === 1 ? "a" : count} ${count === 1 ? one : many}`;
    const read = [
      reads.page && n(reads.page, "page", "pages"),
      reads.chat && n(reads.chat, "chat", "chats"),
      reads.web && n(reads.web, "web page", "web pages"),
      reads.file && n(reads.file, "file", "files"),
      reads.docs && "the Scribe guide",
    ].filter(Boolean);
    const parts = [...searches.slice(0, 3)];
    if (searches.length > 3) parts.push(`${searches.length - 3} more ${searches.length === 4 ? "search" : "searches"}`);
    if (read.length) parts.push(`read ${read.length > 1 ? `${read.slice(0, -1).join(", ")} and ${read[read.length - 1]}` : read[0]}`);
    if (!parts.length) return "";
    const text = parts.join(", ");
    return text[0].toUpperCase() + text.slice(1);
  }

  function helpDuration(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim();
  }

  /**
   * The answer to show from a turn's items: the cards and images it showed, and the text it wrote after
   * its last tool call. Text before a tool call ("Searching your Library…") was narration, shown only
   * while the turn ran.
   */
  function helpAnswer(items) {
    const top = items.filter((it) => !it.parentToolId);
    let lastTool = -1;
    top.forEach((it, i) => {
      if (it.kind === "tool") lastTool = i;
    });
    const answer = top.filter((it, i) => HELP_KINDS.has(it.kind) && (it.kind !== "text" || i > lastTool));
    // A turn that ended on a tool call: its last words are the answer.
    const last = top.filter((it) => it.kind === "text" && it.text?.trim()).pop();
    if (last && !answer.some((it) => it.kind === "text" && it.text?.trim())) answer.push(last);
    return answer;
  }

  const help = {
    root: null,
    input: null,
    result: null,
    status: null,
    modelBtn: null,
    webBtn: null,
    sendBtn: null,
    threadId: null,
    /** Whether the help thread was made with web access on. */
    threadWeb: false,
    askedAt: 0,
    /** The question being answered: drawn when its turn ends. */
    pending: null,
    open: false,
    gen: 0,
    historyBtn: null,
    /** The tab Help was opened over (#1014): Help covers that tab's pane and is in front while it is the active tab. */
    host: null,
    /** The last question asked, shown as the empty field's placeholder; Ctrl+Z puts it back. */
    lastQuery: "",
    typed: false,

    history() {
      try {
        const list = JSON.parse(localStorage.getItem(HELP_HISTORY_KEY) || "[]");
        return Array.isArray(list) ? list.filter((h) => h && typeof h.q === "string" && Array.isArray(h.items)) : [];
      } catch {
        return [];
      }
    },

    /** Save an answer under its question; asking the same question again replaces the older result. */
    remember(q, items, foot = null) {
      // Images and components are served from the thread, which is deleted, so a saved result leaves them out.
      const kept = items.filter((it) => it.kind === "text" || it.kind === "settings").map(({ threadId, parentId, seq, ...rest }) => rest);
      if (!kept.length) return;
      const key = q.trim().toLowerCase();
      const list = [{ q, at: Date.now(), items: kept, ...(foot ? { ms: foot.ms, did: foot.did } : {}) }, ...this.history().filter((h) => h.q.trim().toLowerCase() !== key)].slice(0, HELP_HISTORY_MAX);
      // Over the storage quota: drop the oldest results until it fits.
      for (let n = list.length; n > 0; n--) {
        try {
          localStorage.setItem(HELP_HISTORY_KEY, JSON.stringify(list.slice(0, n)));
          break;
        } catch {}
      }
      this.renderHistoryBtn();
    },

    renderHistoryBtn() {
      if (this.historyBtn) this.historyBtn.hidden = !this.history().length;
    },

    pickHistory(anchor) {
      const items = this.history().map((h) => ({ label: h.q, detail: `${R.timeAgo(h.at)} ago`, icon: "clock", run: () => this.showSaved(h) }));
      openMenu(anchor, items, { search: items.length > 6, width: 340, placeholder: "Search previous results" });
    },

    /** Show a saved result in place of an answer; the help thread, if any, stays as it is. */
    showSaved(h) {
      if (this.pending) return;
      this.clearInput(h.q);
      this.status.replaceChildren();
      const meta = el("div", "help-saved");
      meta.append(icon("clock"), el("span", null, `Saved result · ${R.timeAgo(h.at)} ago`));
      meta.append(button("Ask again", "ag-btn small ghost", () => void this.ask(h.q)));
      this.render(h.items, null, meta, h.ms ? { ms: h.ms, did: h.did || "" } : null);
    },

    model() {
      let saved = null;
      try {
        saved = JSON.parse(localStorage.getItem(HELP_MODEL_KEY) || "null");
      } catch {}
      if (saved?.provider && providerAvailable(saved.provider)) return { provider: saved.provider, model: saved.model || "default" };
      const p = prefs();
      const provider = providerAvailable(p.provider) ? p.provider : S.config.providers.find((x) => x.available)?.id || p.provider;
      return { provider, model: p.models?.[provider] || "default" };
    },

    /** Help questions are lookups: the lowest effort a model offers from low up, else its default. */
    effort({ provider, model }) {
      const efforts = (modelInfo(provider, model)?.efforts || []).map((e) => (typeof e === "string" ? e : e?.id)).filter(Boolean);
      return ["low", "medium"].find((e) => efforts.includes(e)) || null;
    },

    build() {
      const root = el("section", "help-panel");
      root.setAttribute("aria-label", "Help");
      root.hidden = true;
      const inner = el("div", "help-inner");
      const head = el("div", "help-head");
      head.append(el("h1", "help-title", "Help"));
      this.modelBtn = button("", "ag-chip help-model", (event) => this.pickModel(event.currentTarget), "Model for Help");
      this.historyBtn = button(icon("clock"), "ag-icon-btn help-history", (event) => this.pickHistory(event.currentTarget), "Previous results");
      const close = button(icon("close"), "ag-icon-btn help-close", () => this.close(), "Close Help");
      this.webBtn = button("", "ag-chip help-web", () => this.toggleWeb(), "Web access for Help");
      head.append(this.modelBtn, this.webBtn, this.historyBtn, close);
      const form = el("form", "help-ask");
      this.input = el("input", "help-input");
      this.input.type = "text";
      this.input.placeholder = "Ask how to do something in Scribe";
      this.input.setAttribute("aria-label", "Question");
      this.input.autocomplete = "off";
      this.input.spellcheck = false;
      this.sendBtn = button(icon("send"), "help-send", null, "Ask");
      this.sendBtn.type = "submit";
      form.append(this.input, this.sendBtn);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (this.pending) void this.stop();
        else void this.ask(this.input.value);
      });
      this.input.addEventListener("input", () => {
        this.typed = true;
      });
      // Ctrl+Z in the field emptied by a question puts that question back; once typed in, undo is the field's own.
      this.input.addEventListener("keydown", (event) => {
        const undo = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z";
        if (!undo || this.typed || this.input.value || !this.lastQuery) return;
        event.preventDefault();
        this.input.value = this.lastQuery;
        this.input.select();
        this.typed = true;
      });
      this.status = el("div", "help-status");
      this.status.setAttribute("role", "status");
      this.result = el("div", "help-result");
      this.result.setAttribute("aria-live", "polite");
      // The wrapper sticks, so its backdrop covers the whole field, round corners included.
      const ask = el("div", "help-ask-wrap");
      ask.append(form);
      inner.append(head, ask, this.status, this.result);
      root.append(inner);
      root.addEventListener("click", (event) => onLinkClick(event));
      root.addEventListener("auxclick", (event) => onLinkClick(event));
      root.addEventListener("mousedown", preventLinkAutoscroll);
      // Help beside the focused pane comes to the front when clicked, like a pane does.
      root.addEventListener("pointerdown", () => this.focusHost(), true);
      root.addEventListener("focusin", () => this.focusHost());
      // Once the field sticks to the top, the answer fades out under it.
      root.addEventListener("scroll", () => root.classList.toggle("scrolled", root.scrollTop > head.offsetTop + head.offsetHeight), { passive: true });
      root.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !openMenuEl && this.escape()) {
          event.preventDefault();
          event.stopPropagation();
        }
      });
      this.root = root;
      this.renderExamples();
      this.renderHistoryBtn();
      return root;
    },

    show() {
      if (!this.root) document.querySelector("main")?.append(this.build());
      if (!this.root.isConnected) return;
      if (this.threadId && Date.now() - this.askedAt > HELP_IDLE_MS) this.reset();
      this.host = window.scribeApp?.activeId() || null;
      this.root.hidden = false;
      this.open = true;
      this.renderModel();
      this.renderWeb();
      this.sync();
      window.scribeApp?.rerender();
      window.scribeMotion?.reveal(this.root, true, { translate: "translateY(8px)" });
      this.input.focus();
      // A question typed before Help was closed comes back with the caret at its end, not selected for a stray key to replace.
      const end = this.input.value.length;
      this.input.setSelectionRange(end, end);
    },

    close() {
      if (!this.root || this.root.hidden) return false;
      this.root.hidden = true;
      this.open = false;
      this.host = null;
      this.syncDock();
      // A closed Help starts over: the next question gets a fresh thread.
      this.reset();
      // Text still in the field stays for the next time Help opens (#1019).
      const draft = this.input.value;
      this.clearInput("");
      this.input.value = draft;
      this.typed = Boolean(draft);
      this.renderExamples();
      window.scribeApp?.rerender();
      return true;
    },

    toggle() {
      if (this.open && !this.covers(window.scribeApp?.activeId())) this.focusHost();
      else if (this.open) this.close();
      else this.show();
    },

    /** Esc: a peek over Help closes first. */
    escape() {
      if (!this.open || document.querySelector("main.has-peek")) return false;
      return this.close();
    },

    /** Whether Help is in front of this tab: it was opened over it and the tab is the active one. */
    covers(id) {
      return this.open && id != null && id === this.host;
    },

    /** Help clicked while another pane has focus: its tab becomes the active one again. */
    focusHost() {
      if (!this.open || !this.host || this.host === window.scribeApp?.activeId()) return;
      window.scribeApp?.selectTab(this.host);
    },

    /**
     * After every render: Help follows the tab it was opened over, covering only that tab's pane in a
     * split, and closes once that tab is no longer on screen (another tab was picked in its place).
     */
    sync() {
      if (!this.open || !this.root) return;
      const app = window.scribeApp;
      const active = app?.activeId() || null;
      const gone = this.host ? !app?.shownIds().includes(this.host) : active != null;
      if (gone) {
        this.close();
        return;
      }
      const pane = this.host ? app.paneOf(this.host) : "";
      if (pane) this.root.dataset.pane = pane;
      else delete this.root.dataset.pane;
      this.syncDock();
    },

    /** The floating chat, pill and all, stays out of sight while Help is in front of its tab (#1019). */
    syncDock() {
      dock.root?.classList.toggle("help-covered", this.covers(window.scribeApp?.activeId()));
    },

    /** Empty the field, keeping the question as its placeholder. */
    clearInput(query) {
      this.lastQuery = query;
      this.typed = false;
      this.input.value = "";
      this.input.placeholder = query || "Ask how to do something in Scribe";
    },

    /** Drop the thread: it was only ever this panel's. */
    reset() {
      const id = this.threadId;
      this.threadId = null;
      this.pending = null;
      this.gen++;
      this.renderBusy(false);
      this.status.replaceChildren();
      if (id) api("DELETE", `/threads/${encodeURIComponent(id)}`).catch(() => {});
    },

    renderModel() {
      const current = this.model();
      this.modelBtn.replaceChildren(icon("sparkle"), el("span", null, modelLabel(current.provider, current.model) || PROVIDER_LABEL[current.provider] || "Model"));
    },

    web() {
      return localStorage.getItem(HELP_WEB_KEY) === "on";
    },

    renderWeb() {
      const on = this.web();
      this.webBtn.replaceChildren(icon(on ? "globe" : "globeOff"), el("span", null, "Web"));
      this.webBtn.setAttribute("aria-pressed", String(on));
    },

    toggleWeb() {
      localStorage.setItem(HELP_WEB_KEY, this.web() ? "off" : "on");
      this.renderWeb();
      // Like a model change: the next question starts a thread with the new setting.
      if (this.threadId && !this.pending) this.reset();
    },

    pickModel(anchor) {
      const current = this.model();
      openModelMenu(anchor, current, (provider, model) => {
        localStorage.setItem(HELP_MODEL_KEY, JSON.stringify({ provider, model }));
        this.renderModel();
        // The next question goes to the new model in a thread of its own.
        if (this.threadId && !this.pending) this.reset();
      });
    },

    renderExamples() {
      const wrap = el("div", "help-examples");
      wrap.append(el("div", "help-examples-head", "Try"));
      const list = el("div", "help-example-list");
      for (const text of HELP_EXAMPLES) list.append(button(text, "ag-chip help-example", () => void this.ask(text)));
      wrap.append(list);
      const recent = this.history().slice(0, 5);
      if (recent.length) {
        wrap.append(el("div", "help-examples-head", "Previous results"));
        const rows = el("div", "help-recent");
        for (const h of recent) {
          const row = button("", "help-recent-row", () => this.showSaved(h));
          row.append(icon("clock"), el("span", "help-recent-q", h.q), el("span", "help-recent-at", R.timeAgo(h.at)));
          rows.append(row);
        }
        wrap.append(rows);
      }
      this.result.replaceChildren(wrap);
    },

    renderBusy(busy) {
      this.root?.classList.toggle("busy", busy);
      if (!this.sendBtn) return;
      this.sendBtn.replaceChildren(icon(busy ? "stop" : "send"));
      this.sendBtn.dataset.tooltip = busy ? "Stop" : "Ask";
      this.sendBtn.setAttribute("aria-label", busy ? "Stop" : "Ask");
    },

    async ask(raw) {
      const text = String(raw || "").trim();
      if (!text || this.pending) return;
      // A thread made before Web was switched (while a question ran) keeps its old setting: start a new one.
      if (this.threadId && (Date.now() - this.askedAt > HELP_IDLE_MS || this.threadWeb !== this.web())) this.reset();
      const gen = ++this.gen;
      this.askedAt = Date.now();
      this.pending = { text, since: Date.now(), items: new Map(), shown: null };
      this.clearInput(text);
      this.renderBusy(true);
      this.swapResult([]);
      this.paintStatus("Looking it up");
      try {
        if (!this.threadId) {
          const choice = this.model();
          const { thread } = await api("POST", "/threads", { help: true, provider: choice.provider, model: choice.model, effort: this.effort(choice), web: this.web() ? "on" : "off", remember: false });
          if (gen !== this.gen) {
            api("DELETE", `/threads/${encodeURIComponent(thread.id)}`).catch(() => {});
            return;
          }
          this.threadId = thread.id;
          this.threadWeb = this.web();
        }
        await api("POST", `/threads/${encodeURIComponent(this.threadId)}/messages`, { text });
      } catch (err) {
        if (gen !== this.gen) return;
        this.pending = null;
        this.renderBusy(false);
        this.status.replaceChildren();
        this.result.replaceChildren(el("div", "ag-notice error", err.message));
      }
    },

    async stop() {
      const id = this.threadId;
      if (!id) return;
      try {
        await api("POST", `/threads/${encodeURIComponent(id)}/cancel`);
      } catch (err) {
        notice(err.message);
      }
    },

    /** The status line: three dots and a glinting phrase that crossfades when it changes. */
    paintStatus(text) {
      let words = this.status.querySelector(".help-status-words");
      if (!words) {
        const dots = el("span", "help-dots");
        dots.append(el("i"), el("i"), el("i"));
        words = el("span", "help-status-words");
        this.status.replaceChildren(dots, words);
      }
      const current = words.querySelector(".help-status-text:not(.out)");
      if (current?.textContent === text) return;
      const next = el("span", "help-status-text", text);
      if (current) {
        current.classList.add("out");
        current.setAttribute("aria-hidden", "true");
        fadeAway(current);
        if (window.scribeMotion?.enabled()) next.classList.add("in");
      }
      words.append(next);
    },

    /** Events for help threads stop here: the chat's thread lists never see them. */
    owns(msg) {
      if (msg.type === "agent_thread") {
        if (!msg.thread.help) return false;
        if (msg.thread.id === this.threadId) this.onThread(msg.thread);
        return true;
      }
      const id = msg.type === "agent_item" ? msg.item?.threadId : msg.type === "agent_thread_deleted" ? msg.id : msg.threadId;
      if (!id || !(id === this.threadId || S.helpThreads.has(id))) return false;
      if (msg.type === "agent_thread_deleted") S.helpThreads.delete(id);
      if (id === this.threadId && this.pending) {
        if (msg.type === "agent_item") this.onItem(msg.item);
        else if (msg.type === "agent_delta") {
          const item = this.pending.items.get(msg.itemId);
          if (item && msg.append) item.text = (item.text || "") + msg.append;
        }
      }
      return true;
    },

    /** A step of the running turn: name it on the status line, and show text the agent finished before a tool call. */
    onItem(item) {
      const p = this.pending;
      if (item.kind === "user") {
        p.items.clear();
        return;
      }
      if (item.parentToolId) return;
      p.items.set(item.id, { ...item });
      const step = helpStep(item);
      if (step && this.status.childNodes.length) this.paintStatus(step);
      // Text is complete once a later step starts: show the latest finished block, in place of the one before.
      const list = [...p.items.values()];
      const at = list.findIndex((it) => it.id === item.id);
      const done = list.slice(0, at).filter((it) => it.kind === "text" && it.text?.trim()).pop();
      if (done && done.id !== p.shown) {
        p.shown = done.id;
        const out = el("article", "help-answer help-partial");
        const node = this.renderItem(done);
        if (node) out.append(node);
        this.swapResult([out]);
        animateAnswer(out);
      }
    },

    /** Put new content in the result area; an answer already there fades out as the new one comes in. */
    swapResult(nodes) {
      for (const child of [...this.result.childNodes]) {
        if (child.matches?.(".help-answer:not(.out)") && window.scribeMotion?.enabled()) {
          child.classList.add("out");
          child.setAttribute("aria-hidden", "true");
          fadeAway(child);
        } else if (!child.classList?.contains("out")) child.remove();
      }
      this.result.append(...nodes);
    },

    onThread(t) {
      S.helpThreads.add(t.id);
      if (!this.pending) return;
      if (t.status === "running" || t.status === "waiting") {
        this.pending.started = true;
        if (t.status === "waiting") this.paintStatus("Waiting for an answer the Help panel can't show. Stop and ask another way.");
        return;
      }
      // Idle again after running: the turn this question started has ended.
      if (this.pending.started) void this.finish(t.id, this.gen);
    },

    async finish(id, gen) {
      const question = this.pending?.text;
      const ms = Date.now() - (this.pending?.since || Date.now());
      let detail;
      try {
        detail = await api("GET", `/threads/${encodeURIComponent(id)}`);
      } catch (err) {
        detail = { items: [], error: err.message };
      }
      if (gen !== this.gen || id !== this.threadId || !this.pending) return;
      this.pending = null;
      this.renderBusy(false);
      this.status.replaceChildren();
      const items = (detail.items || []).slice().sort((a, b) => a.seq - b.seq);
      let from = -1;
      items.forEach((it, i) => {
        if (it.kind === "user") from = i;
      });
      const turn = items.slice(from + 1);
      const answer = helpAnswer(turn);
      const foot = detail.error ? null : { ms, did: helpSummary(turn) };
      if (question && !detail.error) this.remember(question, answer, foot);
      this.render(answer, detail.error, null, foot);
    },

    render(answer, error, meta = null, foot = null) {
      const out = el("article", "help-answer");
      for (const it of answer) {
        const node = this.renderItem(it);
        if (node) out.append(node);
      }
      if (!out.childNodes.length) out.append(el("p", "ag-muted", error || "No answer came back. Try asking again."));
      // How long the answer took and what the agent did for it (#1019).
      else if (foot) out.append(el("p", "help-foot help-block", [`Answered in ${helpDuration(foot.ms)}`, foot.did].filter(Boolean).join(" · ")));
      this.swapResult([...(meta ? [meta] : []), out]);
      animateAnswer(out);
    },

    renderItem(it) {
      switch (it.kind) {
        case "text": {
          if (!it.text?.trim()) return null;
          const node = el("div", "ag-md help-md");
          R.renderMarkdown(node, it.text, mdCtx);
          return node;
        }
        case "settings": {
          const node = el("div", "ag-card ag-settings-card help-block");
          if (it.title) {
            const head = el("div", "ag-card-head");
            head.append(icon("gear"), el("span", "ag-card-title", it.title));
            node.append(head);
          }
          const body = el("div");
          const { missing } = window.scribeSettingsUI.lend(body, it.ids);
          node.append(body);
          if (missing.length === it.ids.length) return null;
          return node;
        }
        case "component": {
          const node = window.ScribeComponents.render(it, R, mdCtx);
          node?.classList.add("help-block");
          return node;
        }
        case "images": {
          const node = el("div", "ag-output-images help-block");
          for (const file of it.images) {
            const image = el("img");
            image.src = sentFileUrl(it.threadId, file.id);
            image.alt = file.name;
            node.append(image);
          }
          return node;
        }
        case "notice":
          return it.level === "error" ? el("div", "ag-notice error help-block", it.text) : null;
        default:
          return null;
      }
    },
  };

  addEventListener("scribe:render", () => {
    help.sync();
    // Embedded sites don't work with the chat, so its hidden pill steps aside there; Ctrl K still opens it (#1095).
    dock.root?.classList.toggle("embed-active", Boolean(activeTab()?.embedUrl));
  });

  /** Fade a node out where it is, then drop it. */
  function fadeAway(node) {
    if (!window.scribeMotion?.enabled()) {
      node.remove();
      return;
    }
    node.addEventListener("animationend", () => node.remove(), { once: true });
    setTimeout(() => node.remove(), 600);
  }

  /**
   * Bring an answer in word by word: each word fades up from a blur, in reading order, and blocks
   * (code, tables, settings cards) fade in at their place in that order. Inline code, keys and page links
   * come in as one word, and list items and quotes (their bullets and bars) fade in with their first word.
   * The whole answer takes at most about 1.6 s. Reduced motion shows it at once.
   */
  function animateAnswer(root) {
    if (!window.scribeMotion?.enabled()) return;
    const BLOCK = ".ag-code, .ag-table-wrap, pre, table, hr, .help-block, img, svg, iframe, .katex";
    const UNIT = "code, kbd, .ag-board-link";
    const BOX = "li, blockquote";
    const steps = [];
    const walk = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 1) {
          if (child.matches(BLOCK)) steps.push({ block: child });
          else if (child.matches(UNIT)) steps.push({ unit: child });
          else {
            if (child.matches(BOX)) steps.push({ box: child });
            walk(child);
          }
        } else if (child.nodeType === 3 && child.textContent.trim()) steps.push({ text: child });
      }
    };
    walk(root);
    const words = steps.reduce((n, s) => n + (s.text ? s.text.textContent.split(/\s+/).filter(Boolean).length : s.block ? 4 : s.unit ? 1 : 0), 0);
    const step = Math.max(4, Math.min(28, 1600 / Math.max(1, words)));
    let at = 0;
    for (const s of steps) {
      const node = s.block || s.unit || s.box;
      if (node) {
        node.classList.add(s.block ? "help-in" : s.unit ? "help-u" : "help-box");
        node.style.setProperty("--d", `${Math.round(at)}ms`);
        if (s.block) at += step * 4;
        else if (s.unit) at += step;
        continue;
      }
      const parts = s.text.textContent.split(/(\s+)/);
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          frag.append(part);
          continue;
        }
        const w = el("span", "help-w", part);
        w.style.setProperty("--d", `${Math.round(at)}ms`);
        at += step;
        frag.append(w);
      }
      s.text.replaceWith(frag);
    }
  }

  window.scribeChat = { renderProviders: () => agentSettings.renderStatus(), help: { open: () => help.show(), close: () => help.close(), toggle: () => help.toggle(), isOpen: () => help.open, covers: (id) => help.covers(id) }, customModes, customDetail, editCustomMode: (mode, changed) => void editCustomMode(mode, changed), openSettings: () => agentSettings.open(), openModelSources: () => { agentSettings.open(); agentSettings.categories.select(0); agentSettings.sources.scrollIntoView({ block: "center" }); }, closeSettings: () => agentSettings.close(), mcp: { load: () => mcpServers.load(), findImports: (dirs) => mcpServers.findImports(dirs), importOne: (candidate) => mcpServers.importOne(candidate), edit: (scope, name, changed) => void mcpServers.editFrom(scope, name, changed), editJson: (scope, changed) => void mcpServers.jsonFrom(scope, changed), importDialog: (dirs, changed) => void mcpServers.importFrom(dirs, changed), permissions: () => void mcpServers.permissionsDialog() }, hooks: { mount: (node) => hookSettings.mount(node), render: () => hookSettings.render() }, openAllowlists: () => allowlists.open(), modal, shortcut, escape, pageStatus, pageThreads, blankPageTitle, pageRequest, pickWorkspace, ask, askInChat, openWorkspace, recentWorkspaces: () => recentWorkspaceDirs(null, 6), openThread, openAsk, pendingAsks, spaceChanged: () => renderLists(), leaveForSpace, searchThreads, searchThreadMessages: searchMessages, threadTitle, pageActions, runAction, dockProvider: () => dock.view.settings().provider, pickModel, closeMenu: () => { const open = Boolean(openMenuEl); closeMenu(); return open; }, followThread: (threadId, tabId) => dock.followThread(threadId, tabId) };

  /* ---------- boot ---------- */

  /** A chat to open once the threads are in: a toast on another device sent the user here (#906). */
  function openWantedThread() {
    const wanted = new URLSearchParams(location.search).get("thread");
    if (!wanted) return;
    const url = new URL(location.href);
    url.searchParams.delete("thread");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    const go = () => {
      void loadStartupData().then(() => {
        const t = S.threads.get(wanted);
        if (t) openActive(t, false);
      }, () => undefined);
    };
    if (app()?.connected?.()) go();
    else {
      const once = (event) => {
        if (!event.detail?.connected) return;
        removeEventListener("scribe:connection", once);
        go();
      };
      addEventListener("scribe:connection", once);
    }
  }

  function boot() {
    openWantedThread();
    sidebar.mount();
    full.mount();
    dock.mount();
    agentSettings.mount();
    allowlists.mount();
    applyButton();
    // Chat preferences changed in another window or on a paired device (#1023).
    let compactSeen = compactThreads();
    window.addEventListener("scribe:appearance", () => {
      applyButton();
      if (compactThreads() !== compactSeen) {
        compactSeen = compactThreads();
        renderLists();
      }
    });
    toasts.mount();
    staleWorktrees.start();
    const toggleBtn = document.getElementById("agent-toggle");
    toggleBtn?.addEventListener("click", () => shortcut("side"));
    if (toggleBtn) flyout.bind(toggleBtn, "button");
    const origSetThread = sidebar.view.setThread.bind(sidebar.view);
    sidebar.view.setThread = (id) => {
      origSetThread(id);
      if (id) setCurrent(id);
      sidebar.renderList();
    };
    loadStartupData().then(() => {
      if (CHAT) full.open(chatFromWindow(window.scribePopout.chatHandoff() || { threadId: S.current }));
      if (S.sideOpen) sidebar.ensureThread();
      dock.syncThread();
      renderAll();
      window.dispatchEvent(new Event("scribe:threads-ready"));
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
