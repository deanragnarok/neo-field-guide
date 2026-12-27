// Loaded first, in <head>: wallets announce themselves while the page loads, before app.js runs.
window.__neoProviders = [];
window.addEventListener("Neo.DapiProvider.ready", (e) => {
  const p = e?.detail?.provider;
  if (p && !window.__neoProviders.includes(p)) window.__neoProviders.push(p);
  window.dispatchEvent(new Event("neo-providers-changed"));
});
