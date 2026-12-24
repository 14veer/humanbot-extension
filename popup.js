const on = document.getElementById("on"), elo = document.getElementById("elo"),
      v = document.getElementById("v"), st = document.getElementById("status"),
      dg = document.getElementById("diag"), eng = document.getElementById("eng");

function show(s) {
  st.textContent = s || "";
  st.className = s && s.indexOf("failed") === 0 ? "bad" : "";
}

chrome.storage.local.get({ on: true, elo: 1500, hbStatus: "", hbDiag: "" }).then(s => {
  on.checked = s.on;
  elo.value = s.elo;
  v.textContent = s.elo;
  show(s.hbStatus);
  dg.textContent = s.hbDiag;
});

on.onchange = () => chrome.storage.local.set({ on: on.checked });
elo.oninput = () => { v.textContent = elo.value; };
elo.onchange = () => chrome.storage.local.set({ elo: Number(elo.value) });

chrome.storage.onChanged.addListener(c => {
  if (c.hbStatus) show(c.hbStatus.newValue);
  if (c.hbDiag) dg.textContent = c.hbDiag.newValue;
});

const TEST = {
  start: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  long:  "rn1qk2r/ppp2ppp/4pn2/b2p1b2/3P1B2/2P1PN2/PP1N1PPP/R2QKB1R w KQkq - 0 1",
  short: "rn1qk2r/ppp2ppp/4pn2/b2p1b2/3P1B2/2P1PN2/PP1N1PPP/R2QKB1R w - - 0 1"
};

document.getElementById("test").onclick = async () => {
  eng.textContent = "testing…\n";
  await chrome.runtime.sendMessage({ reset: true }).catch(() => {});
  eng.textContent = "";
  for (const [k, fen] of Object.entries(TEST)) {
    const r = await chrome.runtime.sendMessage({ position: fen, elo: Number(elo.value) }).catch(e => ({ error: e.message }));
    eng.textContent += k + " (" + fen.length + " chars) -> " + JSON.stringify(r) + "\n\n";
  }
};

document.getElementById("abi").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ exports: true }).catch(e => ({ error: e.message }));
  eng.textContent = JSON.stringify(r, null, 1);
};

document.getElementById("probe").onclick = async () => {
  eng.textContent = "probing…\n";
  const r = await chrome.runtime.sendMessage({ probe: true }).catch(e => ({ error: e.message }));
  eng.textContent = JSON.stringify(r, null, 1);
};

document.getElementById("probe2").onclick = async () => {
  eng.textContent = "lifecycle…\n";
  const r = await chrome.runtime.sendMessage({ probe2: true }).catch(e => ({ error: e.message }));
  eng.textContent = JSON.stringify(r, null, 1);
};

document.getElementById("cleardiag").onclick = () => chrome.storage.local.set({ hbDiag: "", hbEngine: "" });
