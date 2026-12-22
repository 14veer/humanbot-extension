const on = document.getElementById("on"), elo = document.getElementById("elo"), v = document.getElementById("v");
chrome.storage.local.get({ on: true, elo: 1500 }).then(s => { on.checked = s.on; elo.value = s.elo; v.textContent = s.elo; });
on.onchange = () => chrome.storage.local.set({ on: on.checked });
elo.oninput = () => { v.textContent = elo.value; };
elo.onchange = () => chrome.storage.local.set({ elo: Number(elo.value) });
