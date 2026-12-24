/* Human Bot arrows — chess.com, lichess.org */
(() => {
  "use strict";
  if (window.__hbArrows) return;
  window.__hbArrows = true;

  const NS = "http://www.w3.org/2000/svg";
  const BOARDS = ["#board", "wc-chess-board .board", "wc-chess-board", "chess-board", "#board-single .board", "#board-single", "cg-board", ".board"];
  const WORD = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" };
  const SQ = /^[a-h][1-8]$/;

  let settings = { on: true, elo: 1500 };
  let position = null, drawnFor = null, move = null, ticket = 0, svg = null, sig = "", lastDiag = "", fails = 0;

  const diag = s => chrome.storage.local.set({ hbDiag: s }).catch(() => {});

  function roots() {
    const out = [document];
    for (const h of document.querySelectorAll("wc-chess-board, chess-board, #board-single, #board, cg-board")) {
      if (h.shadowRoot) out.push(h.shadowRoot);
    }
    return out;
  }

  function boardEl() {
    for (const sel of BOARDS) {
      for (const root of roots()) {
        for (const el of root.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect();
          if (r.width < 180 || r.height < 180) continue;
          if (Math.abs(r.width - r.height) > r.width * 0.25) continue;
          return el;
        }
      }
    }
    return null;
  }

  const boardRoot = b => b.shadowRoot || b;

  function flippedFor(board) {
    if (board.classList.contains("flipped")) return true;
    if (board.closest(".flipped, [data-orientation='black'], .orientation-black")) return true;
    return !!document.querySelector(".orientation-black, .board.flipped");
  }

  function describe(el) {
    const dp = el.getAttribute && el.getAttribute("data-piece");
    if (dp && /^[wb][pnbrqk]$/i.test(dp)) {
      const c = dp.toLowerCase();
      return c[0] === "w" ? c[1].toUpperCase() : c[1];
    }
    let type = null, white = null;
    for (const c of el.classList) {
      const lc = c.toLowerCase();
      if (WORD[lc]) type = WORD[lc];
      else if (/^[wb][pnbrqk]$/.test(lc)) { white = lc[0] === "w"; type = lc[1]; }
      else if (/^[pnbrqk]$/.test(lc)) type = lc;
      if (lc === "w" || lc === "white") white = true;
      else if (lc === "b" || lc === "black") white = false;
    }
    if (!type || white === null) return null;
    return white ? type.toUpperCase() : type;
  }

  function squareOf(el, board) {
    const attr = el.getAttribute && (el.getAttribute("data-square") || el.getAttribute("data-sq"));
    if (attr && SQ.test(attr)) return attr;
    for (const c of el.classList) {
      const m = /^square-(\d)(\d)$/.exec(c);
      if (m) return "abcdefgh"[Number(m[1]) - 1] + m[2];
    }
    const host = el.closest("[data-square],[data-sq]");
    if (host) {
      const a = host.getAttribute("data-square") || host.getAttribute("data-sq");
      if (a && SQ.test(a)) return a;
    }
    return fromTransform(el, board);
  }

  function fromTransform(el, board) {
    const r = board.getBoundingClientRect();
    if (!r.width) return null;
    const unit = r.width / 8;
    const t = el.style && el.style.transform;
    if (!t) return null;
    let x = null, y = null, m;
    if ((m = /translate(?:3d)?\(\s*(-?[\d.]+)(%|px|em)?\s*,\s*(-?[\d.]+)(%|px|em)?/i.exec(t))) {
      x = parseFloat(m[1]); y = parseFloat(m[3]);
      const u = (m[2] || "px").toLowerCase();
      if (u === "%") { x /= 100; y /= 100; }
      else if (u !== "em") { x /= unit; y /= unit; }
    } else if ((m = /matrix\(([^)]+)\)/.exec(t))) {
      const p = m[1].split(",").map(Number);
      x = p[4] / unit; y = p[5] / unit;
    }
    if (x === null || !isFinite(x) || !isFinite(y)) return null;
    const col = Math.round(x), row = Math.round(y);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const flipped = flippedFor(board);
    return "abcdefgh"[flipped ? 7 - col : col] + ((flipped ? row : 7 - row) + 1);
  }

  /* 4-field FEN: placement, side, castling, "-". En passant is omitted. */
  function fenFromDom(board) {
    const root = boardRoot(board);
    const grid = {};
    let n = 0;

    for (const el of root.querySelectorAll(".piece, piece, [data-piece]")) {
      const sq = squareOf(el, board);
      const p = sq && describe(el);
      if (p) { grid[sq] = p; n++; }
    }

    if (!n) {
      for (const host of root.querySelectorAll("[data-square],[data-sq]")) {
        const el = host.querySelector(".piece, piece, [data-piece], .w, .b");
        if (!el) continue;
        const a = host.getAttribute("data-square") || host.getAttribute("data-sq");
        const p = a && SQ.test(a) && describe(el);
        if (p) { grid[a] = p; n++; }
      }
    }

    if (!n) return null;

    let placement = "";
    for (let rank = 8; rank >= 1; rank--) {
      let run = 0;
      for (const file of "abcdefgh") {
        const p = grid[file + rank];
        if (p) { if (run) { placement += run; run = 0; } placement += p; }
        else run++;
      }
      if (run) placement += run;
      if (rank > 1) placement += "/";
    }

    let castle = "";
    if (grid.e1 === "K") {
      if (grid.h1 === "R") castle += "K";
      if (grid.a1 === "R") castle += "Q";
    }
    if (grid.e8 === "k") {
      if (grid.h8 === "r") castle += "k";
      if (grid.a8 === "r") castle += "q";
    }

    return placement + " " + sideToMove(board) + " " + (castle || "-") + " -";
  }

  function validFen(fen) {
    if (!fen) return false;
    const parts = fen.split(" ");
    if (parts.length < 4) return false;
    const rows = parts[0].split("/");
    if (rows.length !== 8) return false;
    let wk = 0, bk = 0;
    for (const row of rows) {
      let width = 0;
      for (const ch of row) {
        if (ch >= "1" && ch <= "8") width += Number(ch);
        else { width++; if (ch === "K") wk++; if (ch === "k") bk++; }
      }
      if (width !== 8) return false;
    }
    return wk === 1 && bk === 1 && (parts[1] === "w" || parts[1] === "b");
  }

  function sideToMove(board) {
    // lichess: turn state on .cg-wrap
    if (document.querySelector(".cg-wrap.turn-black")) return "b";
    if (document.querySelector(".cg-wrap.turn-white")) return "w";

    // chess.com: move-list plies
    const plies = document.querySelectorAll(".vertical-move-list .node, .move-list .node, .main-line-ply").length;
    if (plies) return plies % 2 ? "b" : "w";

    // clock indicator fallback
    const flipped = flippedFor(board);
    if (document.querySelector('.clock-bottom.clock-player-turn, [class*="bottom"][class*="player-turn"]')) return flipped ? "b" : "w";
    if (document.querySelector('.clock-top.clock-player-turn, [class*="top"][class*="player-turn"]')) return flipped ? "w" : "b";
    return flipped ? "b" : "w";
  }

  function probe(board, pos) {
    if (!board && window !== top) return;
    const d = JSON.stringify({
      frame: location.pathname.slice(0, 40),
      board: board ? board.tagName.toLowerCase() + (board.id ? "#" + board.id : "") : "NONE FOUND",
      shadow: board ? !!board.shadowRoot : null,
      pieces: board ? boardRoot(board).querySelectorAll(".piece, piece, [data-piece]").length : 0,
      fenLen: pos ? pos.length : 0,
      fen: pos || null,
      move: move || null
    });
    if (d === lastDiag) return;
    lastDiag = d;
    diag(d);
  }

  function clear() { if (svg) { svg.remove(); svg = null; } sig = ""; drawnFor = null; }

  function point(board, r, sq, flipped) {
    const f = sq.charCodeAt(0) - 97, rk = Number(sq[1]) - 1;
    if (!(f >= 0 && f < 8 && rk >= 0 && rk < 8)) return null;
    const w = r.width / 8, h = r.height / 8;
    return { x: ((flipped ? 7 - f : f) + 0.5) * w, y: ((flipped ? rk : 7 - rk) + 0.5) * h, w, h };
  }

  function draw() {
    const board = boardEl();
    if (!settings.on || !move || !board) return clear();
    const r = board.getBoundingClientRect();
    if (r.width < 100) return clear();

    if (!svg) {
      svg = document.createElementNS(NS, "svg");
      svg.setAttribute("style", "position:fixed;left:0;top:0;pointer-events:none;z-index:2147483000;overflow:visible");
      document.documentElement.appendChild(svg);
    }
    svg.style.opacity = drawnFor === position ? ".85" : ".35";

    const s = [r.left, r.top, r.width, r.height].map(Math.round).join(",");
    if (s !== sig) {
      sig = s;
      svg.setAttribute("width", r.width);
      svg.setAttribute("height", r.height);
      svg.setAttribute("viewBox", `0 0 ${r.width} ${r.height}`);
      svg.style.left = r.left + "px";
      svg.style.top = r.top + "px";
    }
    svg.replaceChildren();

    const flipped = flippedFor(board);
    const a = point(board, r, move.slice(0, 2), flipped);
    const b = point(board, r, move.slice(2, 4), flipped);
    if (!a || !b) return clear();

    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (!len) return clear();
    const ux = dx / len, uy = dy / len, w = a.w, k = w * 0.25;
    const x1 = a.x + ux * w * 0.25, y1 = a.y + uy * w * 0.25;
    const bx = b.x - ux * w * 0.42, by = b.y - uy * w * 0.42;

    const line = document.createElementNS(NS, "line");
    line.setAttribute("x1", x1); line.setAttribute("y1", y1);
    line.setAttribute("x2", bx); line.setAttribute("y2", by);
    line.setAttribute("stroke", "#e11d1d");
    line.setAttribute("stroke-width", w * 0.17);
    line.setAttribute("stroke-linecap", "round");
    svg.appendChild(line);

    const poly = document.createElementNS(NS, "polygon");
    poly.setAttribute("fill", "#e11d1d");
    poly.setAttribute("points", `${b.x},${b.y} ${bx - uy * k},${by + ux * k} ${bx + uy * k},${by - ux * k}`);
    svg.appendChild(poly);
  }

  const retry = mine => {
    const wait = 500 * Math.min(fails + 1, 4);
    setTimeout(() => { if (mine === ticket) update(true).catch(() => {}); }, wait);
  };

  async function update(force) {
    const board = boardEl();
    const pos = board && fenFromDom(board);
    probe(board, pos);

    const changed = pos !== position;
    if (!changed && !force) return;

    const mine = ++ticket;
    if (!pos || !settings.on || !validFen(pos)) { position = pos; move = null; return clear(); }
    position = pos;

    if (!chrome.runtime || !chrome.runtime.id) return diag("extension context lost — reload the tab (F5)");

    let res;
    try {
      res = await chrome.runtime.sendMessage({ position: pos, elo: settings.elo });
    } catch (e) {
      fails++;
      return diag("send failed: " + e.message + (fails > 2 ? " — reload the tab (F5)" : ""));
    }
    if (mine !== ticket) return;

    if (res.error || !res.move || res.move === "0000") {
      fails++;
      diag("engine: " + (res.error || "no move") + " | " + JSON.stringify(res.notes || []) + " | shape " + res.shape);
      return retry(mine);
    }

    fails = 0;
    move = res.move;
    drawnFor = position;
    draw();
    probe(board, pos);
  }

  chrome.storage.local.get(settings).then(s => {
    settings = { on: s.on !== false, elo: Number(s.elo) || 1500 };
    setInterval(() => {
      update(false).catch(e => console.warn("Human Bot:", e.message));
      if (move) draw();
    }, 200);
  });

  chrome.storage.onChanged.addListener(c => {
    let need = false;
    if (c.on) { settings.on = c.on.newValue; need = true; }
    if (c.elo) { settings.elo = c.elo.newValue; need = true; }
    if (need) update(true).catch(e => console.warn("Human Bot:", e.message));
  });
})();
