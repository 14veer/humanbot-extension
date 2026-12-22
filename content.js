/* Works only with the chess-review site: it reads the position that the site itself publishes on its board (data-hb). */
(() => {
  const NS = "http://www.w3.org/2000/svg";
  let settings = { on: true, elo: 1500 }, position = null, move = null, ticket = 0, svg = null;

  function clear() { if (svg) svg.remove(); svg = null; }
  function draw() {
    const board = document.getElementById("board");
    const a = move && board && board.querySelector(`[data-sq="${move.slice(0, 2)}"]`);
    const b = move && board && board.querySelector(`[data-sq="${move.slice(2, 4)}"]`);
    if (!settings.on || !a || !b) return clear();
    const r1 = a.getBoundingClientRect(), r2 = b.getBoundingClientRect(), w = r1.width;
    const x1 = r1.left + w / 2, y1 = r1.top + r1.height / 2, x2 = r2.left + r2.width / 2, y2 = r2.top + r2.height / 2;
    const len = Math.hypot(x2 - x1, y2 - y1); if (!len) return clear();
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len, bx = x2 - ux * w * .42, by = y2 - uy * w * .42, k = w * .25;
    if (!svg) {
      svg = document.createElementNS(NS, "svg");
      svg.setAttribute("style", "position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:40;opacity:.8");
      document.body.appendChild(svg);
    }
    svg.innerHTML = `<line x1="${x1 + ux * w * .25}" y1="${y1 + uy * w * .25}" x2="${bx}" y2="${by}" stroke="#e11d1d" stroke-width="${w * .17}" stroke-linecap="round"/>` +
      `<polygon fill="#e11d1d" points="${x2},${y2} ${bx - uy * k},${by + ux * k} ${bx + uy * k},${by - ux * k}"/>`;
  }
  async function update(force) {
    const board = document.getElementById("board");
    const pos = (board && board.dataset.hb) || null;
    if (pos === position && !force) return;
    position = pos; move = null; clear();
    const mine = ++ticket;
    if (!pos || !settings.on) return;
    await new Promise(r => setTimeout(r, 250)); /* skip positions that are only being clicked through */
    if (mine !== ticket) return;
    const started = performance.now();
    const res = await chrome.runtime.sendMessage({ position: pos, elo: settings.elo });
    if (mine !== ticket || !res) return;
    if (res.error) return console.warn("Human Bot:", res.error);
    await new Promise(r => setTimeout(r, Math.max(0, res.delay - (performance.now() - started)))); /* human thinking time */
    if (mine !== ticket || res.move === "0000") return;
    move = res.move; draw();
  }
  chrome.storage.local.get(settings).then(s => {
    settings = s;
    setInterval(() => { update(false).catch(e => console.warn("Human Bot:", e.message)); if (move) draw(); }, 200);
  });
  chrome.storage.onChanged.addListener(c => {
    for (const k in c) settings[k] = c[k].newValue;
    update(true).catch(e => console.warn("Human Bot:", e.message));
  });
})();
