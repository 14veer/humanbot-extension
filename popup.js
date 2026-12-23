const on = document.getElementById("on"), elo = document.getElementById("elo"), v = document.getElementById("v"), st = document.getElementById("status");

function show(s) {
  st.textContent = s || "";
  st.className = s && s.indexOf("failed") === 0 ? "bad" : "ok";
}

chrome.storage.local.get({ on: true, elo: 1500, hbStatus: "" }).then(s => {
  on.checked = s.on;
  elo.value = s.elo;
  v.textContent = s.elo;
  show(s.hbStatus);
});

on.onchange = () => chrome.storage.local.set({ on: on.checked });
elo.oninput = () => { v.textContent = elo.value; };
elo.onchange = () => chrome.storage.local.set({ elo: Number(elo.value) });

chrome.storage.onChanged.addListener(c => {
  if (c.hbStatus) show(c.hbStatus.newValue);
});
