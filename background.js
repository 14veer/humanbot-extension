/* runs the Human Bot engine for the content script */
let X = null, mem = null, abi = null, loading = null, lastStatus = "", fenMode = 0, shapeIdx = -1;

const NODES = 120000;
const SNAP = [800, 1100, 1300, 1500];
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const memNow = () => { mem = X.memory; return new Uint8Array(mem.buffer); };
const str = p => {
  const b = memNow();
  const cap = Math.min(b.length, p + 4096);
  let e = p;
  while (e < cap && b[e]) e++;
  return new TextDecoder().decode(b.slice(p, e));
};
const put = s => {
  const p = X.hb_in();
  const b = new TextEncoder().encode(s + "\0");
  memNow().set(b, p);
};

/* every plausible calling convention for hb_go */
const SHAPES = [
  { id: "in+go3", run: (f, e) => X.hb_go(e, NODES, 0) },
  { id: "fen+go2", run: (f, e) => X.hb_go(f, e) },
  { id: "fen+go3", run: (f, e) => X.hb_go(f, e, NODES) },
  { id: "in+go3b", run: (f, e) => X.hb_go(e, NODES, 1) }
];

const status = s => {
  if (s === lastStatus) return;
  lastStatus = s;
  chrome.storage.local.set({ hbStatus: s }).catch(() => {});
};

const wasi = new Proxy({
  clock_time_get(id, prec, out) { new DataView(mem.buffer).setBigUint64(out, BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6)), true); return 0; },
  fd_write(fd, iov, n, out) { const d = new DataView(mem.buffer); let t = 0; for (let i = 0; i < n; i++) t += d.getUint32(iov + i * 8 + 4, true); d.setUint32(out, t, true); return 0; },
  environ_sizes_get(a, b) { const d = new DataView(mem.buffer); d.setUint32(a, 0, true); d.setUint32(b, 0, true); return 0; },
  proc_exit() { throw new Error("engine stopped"); }
}, { get: (t, k) => t[k] || (() => 0) });

const load = () => loading || (loading = (async () => {
  const bytes = await (await fetch(chrome.runtime.getURL("engine.wasm"))).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi });
  X = instance.exports;
  if (!X.memory) throw new Error("engine.wasm exports no memory");
  mem = X.memory;
  if (X._initialize) X._initialize();

  let nets = "not needed";
  if (X.hb_net && X.hb_netbytes) {
    const names = ["net1100.bin", "net1300.bin", "net1500.bin"];
    const want = X.hb_netbytes();
    for (let i = 0; i < 3; i++) {
      const r = await fetch(chrome.runtime.getURL(names[i]));
      if (!r.ok) throw new Error(names[i] + " is missing");
      const net = new Uint8Array(await r.arrayBuffer());
      if (want && net.length !== want) throw new Error(names[i] + " is " + net.length + " bytes, engine wants " + want);
      memNow().set(net, X.hb_net(i));
    }
    nets = "loaded";
  } else if (X.hb_go) {
    nets = "preloaded";
  }

  if (X.hb_init) {
    try { X.hb_init.length >= 1 ? X.hb_init(Date.now() % 1e9) : X.hb_init(); } catch (e) {}
  }
  if (X.hb_newgame) { try { X.hb_newgame(); } catch (e) {} }

  abi = X.hb_go && X.hb_in && X.hb_out ? "go" : X.hb_best ? "best" : null;
  if (!abi) throw new Error("engine has no usable entry point. exports: " + Object.keys(X).join(","));
  status("engine ready (" + abi + ", nets " + nets + ")");
  return X;
})().catch(e => { loading = null; status("engine failed: " + (e.message || e)); throw e; }));

/* 4 fields as sent, then 6 fields, then castling stripped. Shortest first. */
function fenVariants(fen) {
  const v = [fen];
  if (!/\s+\d+\s+\d+$/.test(fen)) v.push(fen + " 0 1");
  const noCastle = fen.replace(/^(\S+ \S) \S+/, "$1 -");
  if (noCastle !== fen) v.push(noCastle);
  return v;
}

async function think(fen, elo) {
  const variants = fenVariants(fen);
  const vIdx = fenMode > 0 && variants[fenMode] ? [fenMode] : variants.map((_, i) => i);
  const sIdx = shapeIdx >= 0 ? [shapeIdx] : SHAPES.map((_, i) => i);
  const notes = [];
  const note = s => { notes.push(s); if (notes.length > 8) notes.shift(); };

  for (const s of sIdx) {
    for (const v of vIdx) {
      const f = variants[v];
      if (!f) continue;

      if (abi === "go") {
        if (X.hb_newgame) X.hb_newgame();
        put(f);
        const echo = str(X.hb_in());
        if (echo !== f) { note("v" + v + " trunc " + echo.length + "/" + f.length); continue; }
        try { SHAPES[s].run(f, elo); } catch (e) { note("s" + s + " !! " + e.message); continue; }

        let raw = "", tok = "";
        const deadline = performance.now() + 2500;
        while (performance.now() < deadline) {
          raw = str(X.hb_out()).trim();
          tok = raw.split(/\s+/)[0] || "";
          if (UCI.test(tok)) break;
          await sleep(50);
        }
        if (UCI.test(tok)) {
          shapeIdx = s;
          fenMode = v;
          return { move: tok, delay: Number(raw.split(/\s+/)[1]) || 0, notes };
        }
        note("s" + s + "(" + SHAPES[s].id + ") v" + v + " out=" + JSON.stringify(raw.slice(0, 60)));
        continue;
      }

      if (!X.malloc) throw new Error("engine has hb_best but no malloc");
      const buf = X.malloc(1024);
      try {
        const n = X.hb_best(f, elo, 1, buf, 1024);
        const row = (str(buf).trim().split(/\s+/)[0]) || "";
        if (n >= 0 && UCI.test(row)) return { move: row, delay: 350 + Math.random() * 900, notes };
        note("v" + v + " n=" + n + " out=" + JSON.stringify(row));
      } finally { if (X.free) X.free(buf); }
    }
  }
  return { move: null, delay: 0, notes };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    await load();
    if (m.reset) { fenMode = 0; shapeIdx = -1; return reply({ ok: true }); }
    if (m.diag) return reply({ abi, fenMode, shapeIdx });

    if (m.exports) {
      return reply({
        keys: Object.keys(X).map(k => k + "/" + (typeof X[k] === "function" ? X[k].length : "v")),
        netbytes: X.hb_netbytes ? X.hb_netbytes() : null,
        inPtr: X.hb_in ? X.hb_in() : null,
        outPtr: X.hb_out ? X.hb_out() : null,
        memSize: X.memory ? X.memory.buffer.byteLength : null,
        shape: shapeIdx,
        fenMode
      });
    }

    if (m.probe3) {
      const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
      const log = [];
      const out = () => JSON.stringify(str(X.hb_out()).trim());
      if (X.hb_init) { try { log.push("init(1) ret=" + X.hb_init(1)); } catch (e) { log.push("init !! " + e.message); } }
      const attempt = async (label, fn) => {
        put(fen);
        let ret = "";
        try { const v = fn(); if (v !== undefined) ret = " ret=" + v; }
        catch (e) { log.push(label + " !! " + e.message); return; }
        log.push(label + ret + " now=" + out());
        await sleep(900);
        log.push(label + " +0.9s=" + out());
      };
      await attempt("go(fen,1500,120000)", () => X.hb_go(fen, 1500, 120000));
      await attempt("go(fen,1500)", () => X.hb_go(fen, 1500));
      await attempt("go(1500,120000,1)", () => X.hb_go(1500, 120000, 1));
      await attempt("go(1500,120000,0)", () => X.hb_go(1500, 120000, 0));
      await attempt("go(0,1500,120000)", () => X.hb_go(0, 1500, 120000));
      await attempt("go(1,1500,120000)", () => X.hb_go(1, 1500, 120000));
      await attempt("go(1500,0,0)", () => X.hb_go(1500, 0, 0));
      log.push("outPtr=" + X.hb_out());
      return reply({ log });
    }

    const want = Number(m.elo) || 1500;
    const elo = SNAP.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
    const r = await think(String(m.position || "").slice(0, 120), elo);
    reply({ move: r.move || "0000", delay: r.delay, notes: r.notes, abi, shape: shapeIdx, fenMode });
  })().catch(e => reply({ error: String(e.message || e) }));
  return true;
});
