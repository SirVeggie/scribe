/* The Devices category of Settings (#904): this device, paired devices, Add device (a code) and Enter code. */
(function () {
  "use strict";

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label, run, className) => {
    const node = el("button", className, label);
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  };
  const tip = (node, text) => {
    node.dataset.tooltip = text;
    node.setAttribute("aria-description", text);
    return node;
  };
  const section = (title, help) => {
    const node = el("section", "settings-section device-section");
    const heading = el("h3", null, title);
    if (help) {
      const mark = tip(el("button", "search-help", "?"), help);
      mark.type = "button";
      mark.setAttribute("aria-label", `About ${title.toLowerCase()}`);
      heading.append(" ", mark);
    }
    node.append(heading);
    return node;
  };
  const field = (label, value, placeholder) => {
    const wrap = el("label", "ml-field");
    const input = el("input");
    input.type = "text";
    input.value = value || "";
    input.placeholder = placeholder || "";
    input.spellcheck = false;
    input.autocomplete = "off";
    wrap.append(el("span", null, label), input);
    return { wrap, input };
  };

  const selfSection = section(
    "This device",
    "A paired device can do everything here that you can. Devices connect directly over your LAN or a tailnet (Tailscale, WireGuard), with keys swapped when you pair."
  );
  const name = field("Name", "", "e.g. Laptop");
  const idRow = el("div", "setting-row device-detail");
  const fingerprintRow = el("div", "setting-row device-detail");
  // An always-on device (#910) also accepts connections from the internet, so others can relay through it.
  const publicField = field("Public address", "", "Only on an always-on device, e.g. scribe.example.com");
  const publicHint = el("p", "settings-hint");
  publicHint.hidden = true;
  selfSection.append(name.wrap, idRow, fingerprintRow, publicField.wrap, publicHint);

  // The offline mirror (#910): this device's catalog and open tabs, kept on a device that stays on.
  const mirrorSection = section(
    "Offline mirror",
    "A read-only copy that other devices can open while this one is off: the Library's titles, every page that is a tab in a space, and the pages in folders you mark Mirrored."
  );
  const mirrorWrap = el("label", "ml-field");
  const mirrorSelect = el("select");
  mirrorSelect.id = "device-mirror-to";
  mirrorWrap.append(el("span", null, "Mirror to"), mirrorSelect);
  const mirrorStatus = el("p", "settings-hint");
  const heldStatus = el("p", "settings-hint");
  mirrorSection.append(mirrorWrap, mirrorStatus, heldStatus);
  let mirrorPicker = null;
  let mirror = null;

  // Web access (#913): an always-on device serves Scribe to any browser after a Google sign-in. Any paired
  // device sets it up, since the server is usually headless; a browser on the web only reads it.
  const webSection = section(
    "Web access",
    "Open Scribe from any browser, such as a phone, through an always-on device behind a TLS proxy. Sign-in is with Google; only the accounts listed here get in."
  );
  const webDeviceWrap = el("label", "ml-field");
  const webDevice = el("select");
  webDevice.id = "device-web-on";
  webDeviceWrap.append(el("span", null, "On"), webDevice);
  const webHostField = field("Web address", "", "e.g. scribe.example.com");
  const webClientField = field("Google client id", "", "….apps.googleusercontent.com");
  const webAccountsField = field("Allowed accounts", "", "you@gmail.com, separated by commas");
  const webStatus = el("p", "settings-hint");
  const webSessions = el("div", "device-list");
  const webActions = el("div", "settings-actions");
  webSection.append(webDeviceWrap, webHostField.wrap, webClientField.wrap, webAccountsField.wrap, webStatus, webSessions, webActions);
  let webPicker = null;
  let webTarget = "";
  let web = null;

  const pairedSection = section("Paired devices");
  const list = el("div", "device-list");
  const status = el("p", "settings-hint ml-status");
  status.setAttribute("role", "status");
  const panel = el("div", "device-panel");
  panel.hidden = true;
  const actions = el("div", "settings-actions device-actions");
  const addButton = button("Add device", () => addDevice());
  const enterButton = button("Enter code", () => enterCode());
  const leaveButton = button("Leave pairing", async () => {
    if (!(await confirmRevoke("Leave the pairing? This device drops every paired device and they drop it; they stay paired with each other. Rejoining needs a new code.", "Leave"))) return;
    try { render(await request("POST", "/leave")); } catch (err) { say(err.message); }
  }, "device-leave");
  actions.append(addButton, enterButton, leaveButton);
  pairedSection.append(list, status, panel, actions);

  // Settings sync (#1023): one switch per category for the group, and "keeps its own" for this device.
  const syncSection = section(
    "Sync",
    "Each category switched on is the same on all your paired devices; switching one off stops it on all of them. A headless device only passes settings on."
  );
  const syncChoose = el("div", "device-panel sync-choose");
  syncChoose.hidden = true;
  const syncList = el("div", "sync-categories");
  const syncStatus = el("p", "settings-hint");
  syncStatus.setAttribute("role", "status");
  syncSection.append(syncChoose, syncList, syncStatus);
  const SYNC_CATEGORIES = {
    appearance: { label: "Appearance", hint: "Theme, effects and backgrounds, the floating chat's look, Reduce motion and title bar buttons" },
    layout: { label: "Layout and navigation", hint: "Pane sides, page links, the tab strip, Clear, the space switch offer, search prefixes and keyboard shortcuts" },
    chat: { label: "Chat preferences", hint: "Send key, Queue or Steer, empty Enter, reasoning, compact thread lists, presets, suggestions and the agent button" },
    memories: { label: "Memories", hint: "Memories set to This device stay here. Workspace memories go only to devices with a clone of the same git repository." },
    sources: { label: "Sources", hint: "Model, classifier and speech sources, without their API keys. Sources on this computer (127.0.0.1, localhost) stay here. Provider logins never sync: log in on each device." },
    keys: { label: "Include keys", hint: "The sources' API keys, and MCP servers' environment values and headers in offers. They go over the paired link and are saved on each device.", sub: "sources" },
    allowlists: { label: "Allowlists", hint: "Web and command allowlists. Adding an entry on one device adds it on all of them." },
    offers: { label: "Offer MCP servers and plugins", hint: "Servers and plugins another device has and this one doesn't are listed here to add. Nothing is installed on its own; plugins wait for review in Plugins." },
  };
  const PREF_LABELS = {
    "scribe.theme": "Theme", "scribe.tightSmall": "Tighter small text", "scribe.uiEffects": "Interface effects", "scribe.shaders": "Shader effects",
    "scribe.auroraEdge": "Title bar edge", "scribe.newPageBackgrounds": "New page backgrounds",
    "scribe.newPageProviderColors": "Provider colours on New page", "scribe.chromeFx": "Title bar background",
    "scribe.chromeFxWhen": "Title bar motion", "scribe.dock-appearance.v1": "Floating chat look", "scribe.workingFx": "Working thread look",
    "scribe.desktop.reducedMotion": "Reduce motion", "scribe.desktop.hiddenButtons": "Title bar buttons",
    "scribe.agentSide": "Agent pane side", "scribe.librarySide": "Library side", "scribe.linkMode": "Page links open as",
    "scribe.smoothScroll": "Smooth scrolling tab strip", "scribe.showClear": "Clear button", "scribe.spaceSuggest": "Space switch offer",
    "scribe.palettePrefixes": "Search prefixes", "scribe.shortcuts": "Keyboard shortcuts", "scribe.agent.sendKey": "Send with", "scribe.agent.runningSend": "Sending while a turn runs",
    "scribe.agent.emptyEnter": "Enter on an empty composer", "scribe.agent.reasoningOpen": "Reasoning expanded",
    "scribe.agent.compactThreads": "Compact thread list", "scribe.agent.dockCompactThreads": "Compact floating chat list",
    "scribe.agent.showPresets": "Presets", "scribe.agent.showTips": "Suggestions", "scribe.agent.showButton": "Agent button",
  };
  const VALUE_LABELS = { "0": "Off", "1": "On", mod: "Ctrl+Enter", enter: "Enter", tab: "Navigate", peek: "Peek", split: "Split", queue: "Queue", steer: "Steer", send: "Send now", left: "Left", right: "Right" };
  const prefValue = (value) => {
    if (VALUE_LABELS[value]) return VALUE_LABELS[value];
    if (/^[[{]/.test(value)) return "Custom";
    return value.replace(/,/g, ", ").replace(/^./, (c) => c.toUpperCase());
  };
  let sync = null;
  /** Choose setup answers by key: "mine" or "theirs". */
  let choices = {};

  async function syncRequest(method, path, body) {
    const response = await fetch(`/api/settings-sync${path}`, method === "GET" ? {} : {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
    });
    let result = null;
    try { result = await response.json(); } catch { /* an older daemon */ }
    if (!result || (response.status === 404 && !result.error)) throw new Error("Restart Scribe to sync settings.");
    if (!response.ok) throw new Error(result.error || "Could not update sync");
    return result;
  }

  function renderSync(next) {
    sync = next;
    syncSection.hidden = !sync;
    if (!sync) return;
    syncList.replaceChildren();
    const byId = Object.fromEntries(sync.categories.map((c) => [c.id, c]));
    for (const category of sync.categories) {
      const info = SYNC_CATEGORIES[category.id];
      if (!info) continue;
      // Include keys sits under Sources and only matters while Sources syncs here.
      const parent = info.sub ? byId[info.sub] : null;
      if (parent && (!parent.on || parent.keepOwn)) continue;
      const row = el("div", info.sub ? "setting-row sync-sub" : "setting-row");
      const name = tip(el("span", "setting-hinted", info.label), info.hint);
      name.id = `sync-${category.id}-label`;
      const toggle = el("button", "pill-toggle");
      toggle.type = "button";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", String(category.on));
      toggle.setAttribute("aria-labelledby", name.id);
      toggle.addEventListener("click", () => changeSync({ category: category.id, on: !category.on }));
      row.append(name, toggle);
      syncList.append(row);
      if (sync.relay) continue;
      const own = el("label", "ag-check sync-own");
      const box = el("input");
      box.type = "checkbox";
      box.checked = category.keepOwn;
      box.disabled = !category.on;
      box.addEventListener("change", () => changeSync({ category: category.id, keepOwn: box.checked }));
      own.append(box, el("span", null, "This device keeps its own"));
      if (info.sub) own.classList.add("sync-sub");
      syncList.append(own);
    }
    syncStatus.textContent = sync.relay ? "This device is headless: it keeps the shared settings for the others and uses none of them." : "";
    renderChoose();
    renderOffers();
  }

  // Offers (#1024): MCP servers and plugins another device has and this one doesn't.
  const syncOffers = el("div", "sync-offers");
  syncOffers.hidden = true;
  syncSection.insertBefore(syncOffers, syncStatus);
  function renderOffers() {
    const offers = sync?.offers ?? [];
    syncOffers.hidden = !offers.length;
    if (!offers.length) {
      syncOffers.replaceChildren();
      return;
    }
    const rows = offers.map((offer) => {
      const row = el("div", "setting-row sync-offer");
      const info = el("span", "sync-offer-info");
      const kind = offer.kind === "mcp" ? "MCP server" : `Plugin ${offer.detail}`;
      info.append(el("strong", null, offer.label), el("span", "settings-hint", `${kind} on ${offer.from.name}`));
      if (offer.kind === "mcp") {
        const command = el("code", "sync-offer-command", offer.detail);
        info.append(command);
        if (offer.withheld?.length) info.append(el("span", "settings-hint", `Without ${offer.withheld.join(", ")}: add them after.`));
      }
      const add = button(offer.kind === "mcp" ? "Add" : "Review…", async () => {
        add.disabled = true;
        try {
          const result = await syncRequest("POST", "/offers/accept", { kind: offer.kind, id: offer.id });
          renderSync(result.view);
          syncStatus.textContent = offer.kind === "mcp" ? `Added ${offer.label} to your MCP servers.` : "";
          // The plugin now waits for review, as copies do (#907).
          if (offer.kind === "plugin") openSettings("Plugins");
        } catch (err) {
          syncStatus.textContent = err.message;
          add.disabled = false;
        }
      });
      const dismiss = button("Dismiss", async () => {
        try { renderSync(await syncRequest("POST", "/offers/dismiss", { kind: offer.kind, id: offer.id })); } catch (err) { syncStatus.textContent = err.message; }
      });
      row.append(info, add, dismiss);
      return row;
    });
    syncOffers.replaceChildren(el("h4", null, "On your other devices"), ...rows);
  }
  let openSettings = () => {};

  async function changeSync(body) {
    try { renderSync(await syncRequest("PUT", "/category", body)); } catch (err) { syncStatus.textContent = err.message; }
  }

  /** First join: the settings both devices set differently, to keep one device's for all or pick per row. */
  function renderChoose() {
    const pending = sync?.pending;
    syncChoose.hidden = !pending;
    if (!pending) {
      choices = {};
      syncChoose.replaceChildren();
      return;
    }
    const other = pending.from.name;
    for (const key of Object.keys(choices)) if (!pending.rows.some((row) => row.key === key)) delete choices[key];
    const title = el("h4", null, "Choose setup");
    const intro = el("p", "settings-hint", `These settings differ between ${other} and this device. Everything else was merged.`);
    const all = el("div", "settings-actions");
    const pickAll = (choice) => {
      for (const row of pending.rows) choices[row.key] = choice;
      renderChoose();
    };
    all.append(button("Use this device's for all", () => pickAll("mine")), button(`Use ${other}'s for all`, () => pickAll("theirs")));
    const rows = el("div", "sync-choose-rows");
    for (const row of pending.rows) {
      const line = el("div", "setting-row");
      // List items (sources, allowlist entries) come with their name and readable values.
      const shown = (value) => (row.label ? value : prefValue(value));
      const label = el("span", null, row.label || PREF_LABELS[row.key] || row.key);
      label.id = `sync-row-${row.key.replace(/[^\w-]/g, "-")}`;
      const track = el("div", "button-track text-track");
      track.setAttribute("role", "group");
      track.setAttribute("aria-labelledby", label.id);
      for (const [choice, text] of [["mine", `Here: ${shown(row.mine)}`], ["theirs", `${other}: ${shown(row.theirs)}`]]) {
        const pick = button(text, () => {
          choices[row.key] = choice;
          renderChoose();
        });
        pick.setAttribute("aria-pressed", String(choices[row.key] === choice));
        track.append(pick);
      }
      line.append(label, track);
      rows.append(line);
    }
    const done = el("div", "settings-actions");
    const apply = button("Apply", async () => {
      apply.disabled = true;
      try { renderSync(await syncRequest("POST", "/resolve", { choices })); } catch (err) { syncStatus.textContent = err.message; apply.disabled = false; }
    }, "primary");
    apply.disabled = pending.rows.some((row) => !choices[row.key]);
    done.append(el("span", "ml-grow"), apply);
    syncChoose.replaceChildren(title, intro, all, rows, done);
  }

  let view = null;
  let confirmRevoke = async () => true;
  let countdown = 0;
  /** What the panel shows: null, "offer", "enter", or a pairing result. */
  let showing = null;

  async function request(method, path, body) {
    const response = await fetch(`/api/devices${path}`, method === "GET" ? {} : {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
    });
    let result = null;
    try { result = await response.json(); } catch { /* an older daemon answers with a page */ }
    if (!result || (response.status === 404 && !result.error)) throw new Error("Restart Scribe to pair devices.");
    if (!response.ok) throw new Error(result.error || "Could not update devices");
    return result;
  }
  const say = (text) => { status.textContent = text; };

  async function mirrorRequest(method, body) {
    const response = await fetch("/api/mirror", method === "GET" ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
    let result = null;
    try { result = await response.json(); } catch { /* an older daemon */ }
    if (!result || (response.status === 404 && !result.error)) throw new Error("Restart Scribe to use the mirror.");
    if (!response.ok) throw new Error(result.error || "Could not update the mirror");
    return result;
  }

  function renderMirror() {
    // Another device's UI shows this device's list of devices, so its mirror settings would not match it.
    mirrorSection.hidden = !view || !!view.viewing;
    if (mirrorSection.hidden || !mirror) return;
    const options = [["", "None"], ...view.peers.map((peer) => [peer.id, peer.name])];
    mirrorSelect.replaceChildren(...options.map(([value, label]) => {
      const option = el("option", null, label);
      option.value = value;
      return option;
    }));
    mirrorSelect.value = mirror.to || "";
    if (!mirrorPicker) mirrorPicker = window.createSelect ? window.createSelect(mirrorSelect) : null;
    else mirrorPicker.syncSelect?.();
    const target = view.peers.find((peer) => peer.id === mirror.to);
    mirrorStatus.textContent = !mirror.to ? ""
      : mirror.error ? `Not synced: ${mirror.error}`
      : mirror.at ? `Synced ${ago(mirror.at)} · ${mirror.pages} page${mirror.pages === 1 ? "" : "s"} in full`
      : target && !target.online ? `${target.name} is offline; it syncs when it is back.`
      : "Syncing…";
    mirrorStatus.hidden = !mirrorStatus.textContent;
    const held = mirror.held || [];
    heldStatus.textContent = held.length ? `Keeps a mirror of ${held.map((m) => `${m.name} (${ago(m.at)})`).join(", ")}.` : "";
    heldStatus.hidden = !held.length;
  }

  function refreshMirror() {
    mirrorRequest("GET").then((next) => { mirror = next; renderMirror(); }).catch(() => { mirrorSection.hidden = true; });
  }

  mirrorSelect.addEventListener("change", async () => {
    try {
      mirror = { ...mirror, ...(await mirrorRequest("PUT", { to: mirrorSelect.value || null })) };
      renderMirror();
      window.scribeMirrorRefresh?.();
      window.setTimeout(refreshMirror, 1500);
    } catch (err) { say(err.message); refreshMirror(); }
  });

  /** This device's web access, or another one's over the link. */
  const webPath = () => (webTarget && webTarget !== view?.self.id ? `/${encodeURIComponent(webTarget)}/web` : "/web");

  function renderWeb() {
    if (!view?.self) return;
    const devices = [[view.self.id, `${view.self.name} (this device)`], ...view.peers.filter((peer) => peer.online).map((peer) => [peer.id, peer.name])];
    if (!devices.some(([id]) => id === webTarget)) webTarget = view.self.id;
    webDevice.replaceChildren(...devices.map(([value, label]) => {
      const option = el("option", null, label);
      option.value = value;
      return option;
    }));
    webDevice.value = webTarget;
    if (!webPicker) webPicker = window.createSelect ? window.createSelect(webDevice) : null;
    else webPicker.syncSelect?.();
    for (const input of [webHostField.input, webClientField.input, webAccountsField.input]) input.disabled = !web;
    if (!web) {
      webStatus.textContent = "";
      webSessions.replaceChildren();
      webActions.replaceChildren();
      return;
    }
    const active = document.activeElement;
    if (active !== webHostField.input) webHostField.input.value = web.host || "";
    if (active !== webClientField.input) webClientField.input.value = web.clientId || "";
    if (active !== webAccountsField.input) webAccountsField.input.value = (web.accounts || []).join(", ");
    webStatus.textContent = !web.host ? "Off until a web address is set."
      : web.listening ? `Point your TLS proxy at 127.0.0.1:${web.port} for ${web.host} and *.${web.host}.`
      : `Not listening on port ${web.port}: see the log on that device.`;
    webSessions.replaceChildren(...(web.sessions || []).map((session) => {
      const row = el("div", "setting-row ml-source");
      const text = el("span", "ml-source-text");
      text.append(el("strong", null, session.email), el("span", "ml-source-detail", ` ${session.agent}${session.current ? " · this browser" : ""} · ${ago(session.seenAt)}`));
      row.append(text);
      row.append(button("Sign out", () => saveWeb("DELETE", `/sessions/${encodeURIComponent(session.id)}`)));
      return row;
    }));
    webActions.replaceChildren();
    // A browser on the web signs itself out on the sign-in host (src/devices/web.ts).
    if (window.scribeHost?.web) {
      const form = el("form");
      form.method = "post";
      form.action = `https://${window.scribeHost.web}/auth/logout`;
      const out = el("button", null, "Sign out of this browser");
      out.type = "submit";
      form.append(out);
      webActions.append(form);
    }
  }

  async function refreshWeb() {
    try {
      web = await request("GET", webPath());
    } catch (err) {
      web = null;
      webStatus.textContent = err.message;
    }
    renderWeb();
  }

  async function saveWeb(method, path, body) {
    try {
      web = { ...web, ...(await request(method, `${webPath()}${path}`, body)) };
      renderWeb();
    } catch (err) {
      webStatus.textContent = err.message;
    }
  }

  webDevice.addEventListener("change", () => {
    webTarget = webDevice.value;
    web = null;
    renderWeb();
    void refreshWeb();
  });
  for (const [input, key] of [[webHostField.input, "host"], [webClientField.input, "clientId"], [webAccountsField.input, "accounts"]]) {
    input.addEventListener("change", () => saveWeb("PUT", "", { [key]: input.value.trim() }));
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") input.blur(); });
  }

  function ago(at) {
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(at).toLocaleDateString();
  }

  /** What that device's agents may do on this one (#911); each box saves at once. */
  function agentRow(peer) {
    const row = el("div", "device-agents");
    row.append(el("span", null, "Its agents may"));
    const grant = peer.agents || {};
    for (const [key, label] of [["read", "Read pages"], ["write", "Change pages"], ["run", "Run helpers"]]) {
      const box = el("input");
      box.type = "checkbox";
      box.checked = grant[key] === true;
      box.addEventListener("change", async () => {
        try { render(await request("PUT", `/${encodeURIComponent(peer.id)}/agents`, { [key]: box.checked })); } catch (err) { box.checked = !box.checked; say(err.message); }
      });
      const check = el("label", "ag-check");
      check.append(box, el("span", null, label));
      row.append(check);
    }
    return row;
  }

  function render(next) {
    view = next;
    if (document.activeElement !== name.input) name.input.value = view.self.name;
    idRow.replaceChildren(el("span", null, "ID"), el("code", null, view.self.id));
    fingerprintRow.replaceChildren(el("span", null, "Fingerprint"), el("code", null, view.self.fingerprint));
    if (document.activeElement !== publicField.input) publicField.input.value = view.self.public?.host || "";
    publicHint.textContent = view.self.public ? `Listening on every network interface, port ${view.self.port}. Open that port in the firewall or router.` : "";
    publicHint.hidden = !view.self.public;

    list.replaceChildren();
    if (!view.peers.length) list.append(el("p", "settings-hint", "None yet."));
    leaveButton.hidden = !view.peers.length;
    for (const peer of view.peers) {
      const row = el("div", "setting-row ml-source");
      const dot = el("span", `device-dot${peer.online ? " online" : ""}`);
      dot.setAttribute("aria-hidden", "true");
      const text = el("span", "ml-source-text");
      const state = peer.online
        ? `online${peer.via ? ` · via ${peer.via.name}` : ""}${peer.rtt !== undefined ? ` · ${peer.rtt} ms` : ""}`
        : peer.mirror ? `offline · mirror on ${peer.mirror.name}, ${ago(peer.mirror.at)}`
        : peer.lastSeen ? `last seen ${ago(peer.lastSeen)}` : "not seen yet";
      const detail = el("span", "ml-source-detail", ` ${state}`);
      if (peer.error) tip(detail, peer.error).classList.add("setting-hinted");
      text.append(el("strong", null, peer.name), detail);
      const revoke = button("Revoke", async () => {
        if (!(await confirmRevoke(`Revoke “${peer.name}”? It and your other paired devices drop each other's keys; pairing again needs a new code.`, "Revoke"))) return;
        try { render(await request("DELETE", `/${encodeURIComponent(peer.id)}`)); } catch (err) { say(err.message); }
      });
      tip(text, `Fingerprint ${peer.fingerprint}`);
      // Its own UI in this window, through this device's gateway (#905). The list is this device's in
      // every view (#906), so the row of the device being viewed takes you back home.
      const home = peer.id === view.viewing;
      const open = button(home ? "Back" : "Open", () => { location.href = `${home ? window.scribeHost.homeOrigin() : window.scribeHost.deviceOrigin(peer.id)}/`; });
      open.disabled = !peer.online && !home && !peer.mirror;
      row.append(dot, text, open, revoke);
      list.append(row, agentRow(peer));
    }
    if (showing === "offer") {
      if (view.offer) renderOffer();
      else closePanel();
    }
    renderMirror();
    renderWeb();
  }

  function closePanel() {
    clearInterval(countdown);
    showing = null;
    panel.hidden = true;
    panel.replaceChildren();
    actions.hidden = false;
  }

  function openPanel(kind, children) {
    clearInterval(countdown);
    showing = kind;
    panel.replaceChildren(...children);
    panel.hidden = false;
    actions.hidden = true;
  }

  async function addDevice() {
    say("");
    addButton.disabled = true;
    try {
      const result = await request("POST", "/offer");
      view = { ...view, offer: result.offer };
      showing = "offer";
      renderOffer();
    } catch (err) { say(err.message); }
    addButton.disabled = false;
  }

  function renderOffer() {
    const offer = view.offer;
    if (panel.dataset.code === offer.code && showing === "offer" && !panel.hidden) return;
    const qr = el("div", "device-qr");
    // The daemon draws the QR code itself (src/devices/qr.ts); no page content reaches this markup.
    qr.innerHTML = offer.qr;
    qr.setAttribute("role", "img");
    qr.setAttribute("aria-label", "QR code of the pairing code");
    const code = el("code", "device-code", offer.code);
    const expiry = el("p", "settings-hint");
    const tick = () => {
      const left = Math.max(0, Math.round((offer.expiresAt - Date.now()) / 1000));
      expiry.textContent = `On the other device: Settings → Devices → Enter code, or scribe pair <code>. Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}.`;
      if (!left) closePanel();
    };
    const row = el("div", "settings-actions");
    row.append(
      button("Copy code", () => navigator.clipboard?.writeText(offer.code).then(() => say("Copied the code."), () => say("Could not copy."))),
      el("span", "ml-grow"),
      button("Cancel", async () => {
        closePanel();
        try { render(await request("DELETE", "/offer")); } catch (err) { say(err.message); }
      }),
    );
    openPanel("offer", [qr, code, expiry, row]);
    panel.dataset.code = offer.code;
    tick();
    countdown = window.setInterval(tick, 1000);
  }

  function enterCode() {
    say("");
    const code = field("Code", "", "From Add device on the other device");
    const error = el("p", "settings-hint ml-form-error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    const form = el("form", "ml-source-form");
    const pair = el("button", "primary", "Pair");
    pair.type = "submit";
    const row = el("div", "settings-actions");
    row.append(el("span", "ml-grow"), button("Cancel", closePanel), pair);
    form.append(code.wrap, error, row);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      pair.disabled = true;
      error.hidden = true;
      try {
        const result = await request("POST", "/pair", { code: code.input.value });
        showPaired(result);
        refresh();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
      pair.disabled = false;
    });
    delete panel.dataset.code;
    openPanel("enter", [form]);
    code.input.focus();
  }

  /** After pairing, on either side: the words to compare. The other paired devices connect on their own (#931). */
  function showPaired(result) {
    const words = el("p", "device-words");
    words.append(`Paired with ${result.device.name}. Check that it shows the same words: `, el("strong", null, result.words.join(" ")));
    const row = el("div", "settings-actions");
    row.append(el("span", "ml-grow"), button("Done", closePanel));
    delete panel.dataset.code;
    openPanel(result, [words, row]);
  }

  async function saveName() {
    const value = name.input.value.trim();
    if (!view || !value || value === view.self.name) {
      if (view) name.input.value = view.self.name;
      return;
    }
    try { render(await request("PUT", "/self", { name: value })); say(""); } catch (err) { say(err.message); }
  }
  name.input.addEventListener("change", saveName);
  publicField.input.addEventListener("change", async () => {
    try { render(await request("PUT", "/public", { host: publicField.input.value.trim() || null })); say(""); } catch (err) { say(err.message); }
  });
  publicField.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") publicField.input.blur();
  });
  name.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") name.input.blur();
  });

  function refresh() {
    request("GET", "").then(render).catch((err) => say(err.message));
    syncRequest("GET", "/status").then(renderSync).catch(() => renderSync(null));
    refreshMirror();
    void refreshWeb();
  }

  window.scribeDevicesSettings = {
    sections: [selfSection, pairedSection, syncSection, mirrorSection, webSection],
    /** The daemon's settings_sync event: a switch flipped, or a Choose setup waits. */
    syncChanged: renderSync,
    /** `confirm(message, label)` resolves true when the user agrees to revoke a device. */
    init({ confirm, open }) {
      if (confirm) confirmRevoke = confirm;
      if (open) openSettings = open;
    },
    refresh,
    /** The daemon's device_paired event: this device's code was used. */
    paired(result) {
      showPaired(result);
      refresh();
    },
  };
})();
