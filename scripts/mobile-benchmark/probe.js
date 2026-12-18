// A fresh same-origin frame resets the mounted deck, while keeping browser caches intact.
async function measureWorkspace(fixture, view, key, { includeReturn, waitForTap, reopen } = {}) {
  const { url, manifest, serverId } = fixture;
  const check = (condition, message) => { if (!condition) throw new Error(view + "/" + key + " " + message); };
  check(location.hostname === "127.0.0.1" && location.origin === url, "Use the loopback fixture");
  check(["native", "tree"].includes(view) && manifest[key]?.title === "Bench-" + key, "Unknown case");
  const frame = document.querySelector("#phone");
  const route = (id) => "/h/" + serverId + "/workspace/" + manifest[id].workspaceId;
  const deck = (id) => '[data-testid="workspace-deck-entry-' + serverId + ':' + manifest[id].workspaceId + '"]';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(ready, label) {
    const end = performance.now() + 12000;
    while (!ready()) {
      check(performance.now() < end, "Timeout waiting for " + label);
      await sleep(40);
    }
  }
  localStorage.setItem("sidebar.view", view === "tree" ? "tree-sidebar/tree-sidebar" : "default");
  const last = frame.contentDocument;
  frame.src = url + route("Start");
  await until(() => frame.contentDocument !== last && frame.contentDocument?.querySelector(deck("Start") +
    ' [data-testid="agent-chat-scroll"]')?.textContent.includes("VISIBLE-Start"), "initial chat");
  const win = frame.contentWindow;
  const doc = win.document;
  const select = s => doc.querySelector(s);
  const next = () => new Promise(resolve => win.requestAnimationFrame(() => resolve(performance.now())));
  const visibleMenu = () => [...doc.querySelectorAll('[data-testid="menu-button"]')].find(el => el.getBoundingClientRect().width);

  function markerVisible(tail, chat, marker) {
    const walker = doc.createTreeWalker(tail, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.nodeValue.indexOf(marker);
      if (start < 0) continue;
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + marker.length);
      const text = range.getBoundingClientRect();
      const area = chat.getBoundingClientRect();
      return text.width > 0 && text.top >= area.top && text.bottom <= area.bottom &&
        text.left >= area.left && text.right <= area.right && chat.contains(doc.elementFromPoint(text.x + 1, text.y + 1));
    }
    return false;
  }
  const backdrop = () => select('[data-testid="agent-list-backdrop"]');
  await sleep(750);
  check(!doc.hidden && win.innerWidth === 390 && win.innerHeight === 844 && select('[data-testid="compact-shell"]'), "Expected visible compact layout");
  check(!select(deck(key)) && win.location.pathname === route("Start"), "Unexpected mounted target or route");

  async function visit(id, retained) {
    const menu = visibleMenu();
    check(menu && !backdrop(), "Drawer must start closed");
    const rowSelector = view === "tree"
      ? '[data-testid="plugin-sidebar-view"] [aria-label="Open ' + manifest[id].title + '"]'
      : '[data-testid="sidebar-workspace-row-' + serverId + ':' + manifest[id].workspaceId + '"]';
    const start = performance.now();
    menu.click();
    let row, panel, opened, previousOpen = start, openGap = 0;
    while (!opened) {
      const now = await next();
      openGap = Math.max(openGap, now - previousOpen);
      previousOpen = now;
      check(now - start < 6000, "Check the " + view + " sidebar, plugin approval and project expansion");
      row = select(rowSelector);
      if (!row || !backdrop()) continue;
      panel = row;
      while (panel && !panel.style.transform.startsWith("translateX(")) panel = panel.parentElement;
      if (panel?.style.transform === "translateX(0px)") opened = now;
    }
    // Keep a separate idle reference. Slow frame delivery can predate the tap.
    let quietGap = 0, lastIdle = performance.now(), idleFrame;
    function idle() {
      const now = performance.now();
      quietGap = Math.max(quietGap, now - lastIdle);
      lastIdle = now;
      idleFrame = win.requestAnimationFrame(idle);
    }
    idleFrame = win.requestAnimationFrame(idle);
    await sleep(180);
    win.cancelAnimationFrame(idleFrame);
    quietGap = Math.max(quietGap, performance.now() - lastIdle);
    const box = row.getBoundingClientRect();
    check(box.width && row.contains(doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)), "Target missing or covered");
    check(!!select(deck(id)) === retained, "Unexpected deck retention");
    const tasks = [];
    const observer = win.PerformanceObserver?.supportedEntryTypes.includes("longtask")
      ? new win.PerformanceObserver(list => tasks.push(...list.getEntries())) : null;
    observer?.observe({ type: "longtask" });
    try {
      const offset = win.performance.timeOrigin - performance.timeOrigin;
      const t = waitForTap ? await waitForTap(row, manifest[id].title) : performance.now();
      if (!waitForTap) row.click();
      const handler = waitForTap ? null : Math.round(performance.now() - t);
      let previous = t, firstFrame, moved, routed, mounted, closed, ready, maxGap = 0, drawerGap = 0, over50 = 0;
      while (true) {
        const now = await next();
        const ms = now - t;
        firstFrame ??= ms;
        const gap = now - previous;
        previous = now;
        check(ms < 10000 && !doc.hidden, "Navigation timeout or hidden frame");
        maxGap = Math.max(maxGap, gap);
        if (gap > 50) over50++;
        if (!closed) {
          drawerGap = Math.max(drawerGap, gap);
          check(panel.isConnected, "Drawer was replaced");
          if (panel.style.transform !== "translateX(0px)") moved ??= ms;
          if (!backdrop() && panel.style.transform === "translateX(-390px)") closed = ms;
        }
        if (win.location.pathname === route(id)) routed ??= ms;
        if (routed && !ready) {
          const chat = select(deck(id) + ' [data-testid="agent-chat-scroll"]');
          const rows = chat?.querySelectorAll("[data-history-row-id]");
          const tail = rows?.[rows.length - 1];
          if (tail?.textContent.includes("VISIBLE-" + id)) {
            mounted ??= ms;
            if (closed && chat.style.opacity !== "0" && markerVisible(tail, chat, "VISIBLE-" + id)) ready = ms;
          }
        }
        if (ready && (reopen || ms >= Math.max(1000, ready + 300))) break;
      }
      if (observer) tasks.push(...observer.takeRecords());
      const durations = tasks.filter(task => task.startTime + task.duration + offset > t).map(task => task.duration);
      const times = { open: opened - start, openGap, quietGap, firstFrame, moved, routed, mounted, closed, ready, drawerGap, maxGap };
      if (reopen) {
        const button = visibleMenu();
        check(button, "Missing menu on the destination");
        const rect = button.getBoundingClientRect();
        check(button.contains(doc.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)), "Menu covered");
        const origin = performance.now();
        button.click();
        while (true) {
          const elapsed = (await next()) - origin;
          check(elapsed < 6000 && !doc.hidden, "Reopen timeout");
          if (panel.style.transform !== "translateX(-390px)") times.reopenMoved ??= elapsed;
          if (backdrop() && panel.style.transform === "translateX(0px)" && select(rowSelector)) {
            times.reopened = elapsed;
            break;
          }
        }
      }
      return { view, key: id, retained, input: waitForTap ? "pointerup" : "click", handler,
        ...Object.fromEntries(Object.entries(times).map(([k, n]) => [k, Math.round(n)])),
        over50, longTasks: observer ? durations.length : null, blocking: observer ? durations.reduce((a, b) => a + b - 50, 0) : null };
    } finally {
      observer?.disconnect();
    }
  }
  const results = [await visit(key, false)];
  if (includeReturn && !reopen) {
    await visit("Start", true);
    results.push(await visit(key, true));
  }
  return results;
}
