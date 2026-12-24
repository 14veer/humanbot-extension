/* runs the Human Bot engine for the content script */
let X = null, mem = null, abi = null, loading = null, lastStatus = "", fenMode = 0;

const NODES = 120000;
const SNAP = [800, 1100, 1300, 1500];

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

function think(fen, elo) {
  const variants = fenVariants(fen);
  const order = fenMode > 0 && variants[fenMode] ? [fenMode] : variants.map((_, i) => i);
  const notes = [];
  const st = () => { try { return X.hb_state ? X.hb_state() : "none"; } catch (e) { return "err"; } };

  for (const i of order) {
    const f = variants[i];
    if (!f) continue;

    if (abi === "go") {
      if (X.hb_newgame) X.hb_newgame();
      const before = st();
      put(f);
      const echo = str(X.hb_in());
      if (echo !== f) { notes.push("v" + i + " truncated " + echo.length + "/" + f.length); continue; }
      X.hb_go(elo, NODES, 0);
      const raw = str(X.hb_out()).trim();
      const out = raw.split(/\s+/);
      const tok = out[0] || "";
      if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(tok)) {
        fenMode = i;
        return { move: tok, delay: Number(out[1]) || 0, variant: i, notes };
      }
      notes.push("v" + i + " state " + before + "->" + st() + " out=" + JSON.stringify(raw.slice(0, 80)));
      continue;
    }

    if (!X.malloc) throw new Error("engine has hb_best but no malloc");
    const buf = X.malloc(1024);
    try {
      const n = X.hb_best(f, elo, 1, buf, 1024);
      const row = (str(buf).trim().split(/\s+/)[0]) || "";
      if (n >= 0 && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(row)) {
        fenMode = i;
        return { move: row, delay: 350 + Math.random() * 900, variant: i, notes };
      }
      notes.push("v" + i + " n=" + n + " out=" + JSON.stringify(row));
    } finally { if (X.free) X.free(buf); }
  }
  return { move: null, delay: 0, variant: -1, notes };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    await load();
    if (m.reset) { fenMode = 0; return reply({ ok: true, fenMode }); }
    if (m.diag) return reply({ abi, fenMode });

    if (m.exports) {
      return reply({
        keys: Object.keys(X).map(k => k + "/" + (typeof X[k] === "function" ? X[k].length : "v")),
        netbytes: X.hb_netbytes ? X.hb_netbytes() : null,
        inPtr: X.hb_in ? X.hb_in() : null,
        outPtr: X.hb_out ? X.hb_out() : null,
        memSize: X.memory ? X.memory.buffer.byteLength : null,
        goLen: X.hb_go ? X.hb_go.length : null,
        initLen: X.hb_init ? X.hb_init.length : null,
        state: X.hb_state ? X.hb_state() : null
      });
    }

    if (m.probe) {
      const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
      const tries = [];
      const run = (label, fn) => {
        try { put(fen); fn(); tries.push(label + " -> " + JSON.stringify(str(X.hb_out()).trim())); }
        catch (e) { tries.push(label + " !! " + e.message); }
      };
      run("go(1500,120000,0)", () => X.hb_go(1500, 120000, 0));
      run("go(1500,120000)", () => X.hb_go(1500, 120000));
      run("go(1500,3000,120000)", () => X.hb_go(1500, 3000, 120000));
      run("go(120000,1500,0)", () => X.hb_go(120000, 1500, 0));
      run("go(1500,0,0)", () => X.hb_go(1500, 0, 0));
      run("go(2,120000,0) netindex", () => X.hb_go(2, 120000, 0));
      if (X.hb_init) { try { X.hb_init(); } catch (e) {} }
      run("after init() go(1500,120000,0)", () => X.hb_go(1500, 120000, 0));
      return reply({ tries });
    }

    if (m.probe2) {
      const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
      const st = () => { try { return X.hb_state ? X.hb_state() : "none"; } catch (e) { return "err"; } };
      const log = [];
      const step = (label, fn) => {
        try { fn(); log.push(label); } catch (e) { log.push(label + " !! " + e.message); }
      };
      log.push("state at boot: " + st());
      step("hb_newgame()", () => X.hb_newgame());
      log.push("state after newgame: " + st());
      put(fen);
      step("go(1500,120000,0)", () => X.hb_go(1500, 120000, 0));
      log.push("out: " + JSON.stringify(str(X.hb_out()).trim()) + " | state: " + st());
      step("hb_newgame()", () => X.hb_newgame());
      put(fen);
      step("go(1500,3000,120000)", () => X.hb_go(1500, 3000, 120000));
      log.push("out: " + JSON.stringify(str(X.hb_out()).trim()) + " | state: " + st());
      step("init+newgame+go", () => { X.hb_init(12345); X.hb_newgame(); put(fen); X.hb_go(1500, 120000, 0); });
      log.push("out: " + JSON.stringify(str(X.hb_out()).trim()) + " | state: " + st());
      return reply({ log });
    }

    const want = Number(m.elo) || 1500;
    const elo = SNAP.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
    const r = think(String(m.position || "").slice(0, 120), elo);
    reply({ move: r.move || "0000", delay: r.delay, variant: r.variant, notes: r.notes, abi, fenMode });
  })().catch(e => reply({ error: String(e.message || e) }));
  return true;
});
