/* runs the Human Bot engine for the content script */
let X = null, mem = null, abi = null, loading = null, lastStatus = "";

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

  abi = X.hb_go && X.hb_in && X.hb_out ? "go" : X.hb_best ? "best" : null;
  if (!abi) throw new Error("engine has no usable entry point. exports: " + Object.keys(X).join(","));
  status("engine ready (" + abi + ", nets " + nets + ")");
  return X;
})().catch(e => { loading = null; status("engine failed: " + (e.message || e)); throw e; }));

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    await load();
    if (m.diag) return reply({ abi });

    const elo = Math.min(1500, Math.max(800, Number(m.elo) || 1500));
    let move = null, delay = 0;

    if (abi === "go") {
      put(String(m.position || "").slice(0, 90));
      X.hb_go(elo, 600000, 0);
      const out = str(X.hb_out()).trim().split(/\s+/);
      if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(out[0] || "")) move = out[0];
      delay = Number(out[1]) || 0;
    } else {
      if (!X.malloc) throw new Error("engine has hb_best but no malloc");
      const buf = X.malloc(1024);
      let n = 0;
      try {
        n = X.hb_best(String(m.position || ""), elo, 1, buf, 1024);
        if (n < 0) throw new Error("engine rejected the position (" + n + ")");
        const row = str(buf).trim().split(/\s+/)[0];
        if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(row || "")) move = row;
      } finally { if (X.free) X.free(buf); }
      delay = 350 + Math.random() * 900;
    }

    reply({ move: move || "0000", delay });
  })().catch(e => reply({ error: String(e.message || e) }));
  return true;
});
