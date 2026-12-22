/* runs the Human Bot engine for the content script */
let X, mem;
const str = p => { const b = new Uint8Array(mem.buffer); let e = p; while (b[e]) e++; return new TextDecoder().decode(b.slice(p, e)); };
const put = s => { const b = new TextEncoder().encode(s + "\0"); new Uint8Array(mem.buffer).set(b, X.hb_in()); };
const wasi = new Proxy({
  clock_time_get(id, prec, out) { new DataView(mem.buffer).setBigUint64(out, BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6)), true); return 0; },
  fd_write(fd, iov, n, out) { const d = new DataView(mem.buffer); let t = 0; for (let i = 0; i < n; i++) t += d.getUint32(iov + i * 8 + 4, true); d.setUint32(out, t, true); return 0; },
  environ_sizes_get(a, b) { const d = new DataView(mem.buffer); d.setUint32(a, 0, true); d.setUint32(b, 0, true); return 0; },
  proc_exit() { throw new Error("engine stopped"); }
}, { get: (t, k) => t[k] || (() => 0) });
let ready = null;
const load = () => ready || (ready = (async () => {
  const bytes = await (await fetch(chrome.runtime.getURL("engine.wasm"))).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: wasi });
  X = instance.exports; mem = X.memory; if (X._initialize) X._initialize();
  const names = ["net1100.bin", "net1300.bin", "net1500.bin"];
  for (let i = 0; i < 3; i++) {
    const r = await fetch(chrome.runtime.getURL(names[i])); if (!r.ok) throw new Error(names[i] + " is missing");
    const net = new Uint8Array(await r.arrayBuffer());
    if (net.length !== X.hb_netbytes()) throw new Error(names[i] + " is damaged");
    new Uint8Array(mem.buffer).set(net, X.hb_net(i));
  }
  X.hb_init(Date.now() % 1e9);
})().catch(e => { ready = null; throw e; }));
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    await load();
    put(m.position);
    X.hb_go(m.elo, 600000, 0);
    const [move, delay] = str(X.hb_out()).split(" ");
    reply({ move, delay: Number(delay) });
  })().catch(e => reply({ error: String(e.message || e) }));
  return true;
});
