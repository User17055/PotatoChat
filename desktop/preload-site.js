// A ponte do site com o app, com o mesmo nome e formato da do app do Android. Aqui só a Netflix e a HBO Max usam;
// os outros avisos que o site manda por ela (chamada, janelinha) o app ignora.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("PotatoAndroid", { postMessage: (raw) => ipcRenderer.send("potato-site", String(raw)) });
contextBridge.exposeInMainWorld("__potatoNativeStream", true);
contextBridge.exposeInMainWorld("__potatoEmbeddedStream", true);

// A página só fornece o retângulo do player; a conta do serviço fica em outro WebContents.
addEventListener("DOMContentLoaded", () => {
  let panel, surface, last = "", scheduled = false;
  function mount() {
    const stage = document.querySelector("#watch-stage");
    if (!stage || panel?.isConnected) return;
    panel = document.createElement("section");
    panel.id = "watch-desktop";
    panel.hidden = true;
    Object.assign(panel.style, { position: "absolute", inset: "0", zIndex: "4", display: "none", background: "#111", color: "#fff" });
    const bar = document.createElement("nav");
    bar.setAttribute("aria-label", "Player integrado");
    Object.assign(bar.style, { height: "40px", display: "flex", alignItems: "center", gap: "8px", padding: "0 10px", boxSizing: "border-box", font: "13px system-ui" });
    for (const [label, action] of [["Voltar", "back"], ["Recarregar", "reload"], ["Fechar player", "close"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      Object.assign(button.style, { background: "#29292e", color: "#fff", border: "0", borderRadius: "6px", padding: "5px 10px", cursor: "pointer" });
      button.addEventListener("click", () => ipcRenderer.send("potato-stream-control", action));
      bar.append(button);
    }
    surface = document.createElement("div");
    surface.id = "watch-desktop-surface";
    Object.assign(surface.style, { position: "absolute", inset: "40px 0 0" });
    panel.append(bar, surface);
    stage.append(panel);
    new ResizeObserver(schedule).observe(surface);
  }
  function layout() {
    scheduled = false;
    mount();
    let bounds = null;
    if (surface && !panel.hidden && surface.checkVisibility()) {
      const r = surface.getBoundingClientRect();
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      const width = Math.min(innerWidth, r.right) - x, height = Math.min(innerHeight, r.bottom) - y;
      // Uma camada HTML (modal, menu, animação) deve continuar por cima do serviço nativo.
      const top = document.elementFromPoint(x + width / 2, y + height / 2);
      const modal = [...document.querySelectorAll('.modal:not(.hidden), dialog[open]')].some(el => el.checkVisibility());
      if (width > 1 && height > 1 && surface.contains(top) && !modal) bounds = { x, y, width, height };
    }
    const next = JSON.stringify(bounds);
    if (next !== last) { last = next; ipcRenderer.send("potato-stream-bounds", bounds); }
  }
  function schedule() {
    if (!scheduled) { scheduled = true; setTimeout(layout, 16); }
  }
  ipcRenderer.on("potato-stream-visible", (_event, visible) => {
    mount();
    last = "";
    if (panel) { panel.hidden = !visible; panel.style.display = visible ? "block" : "none"; }
    schedule();
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
  addEventListener("resize", schedule);
  addEventListener("scroll", schedule, true);
  // O palco também muda de posição durante a abertura da sala, sem mudar de tamanho.
  setInterval(schedule, 250);
  schedule();
});
