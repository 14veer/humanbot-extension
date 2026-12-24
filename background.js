/* runs the Human Bot engine for the content script */
let X = null, mem = null, abi = null, loading = null, lastStatus = "", fenMode = 0, shapeIdx = -1;

const TIME_MS = 2000;       // hard cap so we never hang even if arg 2 is ms
const NODES = 120000;       // only used in the shape that treats arg 2 as nodes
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

/* hb_go(elo, budget, mode). budget=TIME_MS first in case arg 2 is ms.
   We do NOT include any shape that passes the FEN string — ToInt32(string)=0. */
const SHAPES = [
  { id: "elo,2000ms,0", run: (f, e) => X.hb_go(e, TIME_MS, 0) },
  { id: "elo,120k,0",   run: (f, e) => X.hb_go(e, NODES,   0) },
  { id: "elo,2000ms,1", run: (f, e) => X.hb_go(e, TIME_MS, 1) },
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
  }

  if (X.hb_init) { try { X.hb_init.length >= 1 ? X.hb_init(Date.now() % 1e9) : X.hb_init(); } catch (e) {} }
  if (X.hb_newgame) { try { X.hb_newgame(); } catch (e) {} }

  abi = X.hb_go && X.hb_in && X.hb_out ? "go" : null;
  if (!abi) throw new Error("engine has no usable entry point. exports: " + Object.keys(X).join(","));
  status("engine ready (" + abi + ", nets " + nets + ")");
  return X;
})().catch(e => { loading = null; status("engine failed: " + (e.message || e)); throw e; }));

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

      if (X.hb_newgame) X.hb_newgame();
      put(f);
      if (str(X.hb_in()) !== f) { note("v" + v + " trunc"); continue; }

      const t0 = performance.now();
      try { SHAPES[s].run(f, elo); }
      catch (e) { note("s" + s + " !! " + e.message); continue; }
      const blocked = performance.now() - t0;

      let raw = "", tok = "";
      const deadline = performance.now() + 4000;
      while (performance.now() < deadline) {
        raw = str(X.hb_out()).trim();
        tok = raw.split(/\s+/)[0] || "";
        if (UCI.test(tok)) break;
        if (X.hb_state) { try { X.hb_state(); } catch (e) {} }
        await sleep(40);
      }
      if (UCI.test(tok)) {
        shapeIdx = s; fenMode = v;
        return { move: tok, delay: Number(raw.split(/\s+/)[1]) || 0, notes, shape: s, blocked: Math.round(blocked) };
      }
      note("s" + s + " v" + v + " blocked=" + Math.round(blocked) + "ms out=" + JSON.stringify(raw.slice(0, 40)));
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
        shape: shapeIdx, fenMode
      });
    }

    if (m.hbprobe) {
      const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
      const log = [];
      if (X.hb_newgame) X.hb_newgame();
      put(fen);
      const t0 = performance.now();
      try { X.hb_go(1500, 2000, 0); } catch (e) { log.push("go threw: " + e.message); }
      log.push("hb_go blocked for " + (performance.now() - t0).toFixed(0) + "ms");
      const out = () => JSON.stringify(str(X.hb_out()).trim().slice(0, 60));
      log.push("state after go=" + (X.hb_state ? X.hb_state() : "N/A") + " out=" + out());
      for (let i = 0; i < 15; i++) {
        await sleep(100);
        if (X.hb_state) try { X.hb_state(); } catch (e) {}
        log.push("t+" + ((i + 1) * 100) + "ms state=" + (X.hb_state ? X.hb_state() : "N/A") + " out=" + out());
        if (UCI.test(str(X.hb_out()).trim().split(/\s+/)[0] || "")) break;
      }
      return reply({ log });
    }

    const want = Number(m.elo) || 1500;
    const elo = SNAP.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
    const r = await think(String(m.position || "").slice(0, 120), elo);
    reply({ move: r.move || "0000", delay: r.delay, notes: r.notes, abi, shape: shapeIdx, fenMode });
  })().catch(e => reply({ error: String(e.message || e) }));
  return true;
});
