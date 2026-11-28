// Potato Chat no computador: a janela abre o mesmo site (tudo igual ao navegador). O app acrescenta o que o navegador
// não dá: transmitir a tela com o som do computador sem extensão e a Netflix e a HBO Max dentro dele, seguindo a
// Batata Watch Party como no Rave. A ponte é a mesma do app do Android (StreamOverlay.kt + assets/stream-sync.js).
const { app, BrowserWindow, WebContentsView, components, desktopCapturer, ipcMain, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");

const SITE = process.env.POTATO_SITE || "https://potato.andrejrs.com.br/";
const SITE_ORIGIN = new URL(SITE).origin;
const STREAM_DOMAINS = ["netflix.com", "max.com", "hbomax.com"];
const SYNC = fs.readFileSync(app.isPackaged ? path.join(process.resourcesPath, "stream-sync.js") : path.join(__dirname, "../android/app/src/main/assets/stream-sync.js"), "utf8");
const ICON = path.join(__dirname, "icon.png");
// Um Chrome comum, como no Android: a Netflix recusa navegador que ela não conhece. O site ainda sabe que é o app.
const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome.split(".")[0]}.0.0.0 Safari/537.36`;

let site = null;
let stream = null;
let widevine = null;
let streamBounds = null;
let streamRoom = null;
let streamDismissed = false;
let streamRequest = 0;

const titleId = (url) => (String(url || "").match(/\/watch\/([^?#]+)/) || [])[1] || "";
const streamUrl = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.port && STREAM_DOMAINS.some(domain => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
};
const fromSite = (url) => {
  try {
    return new URL(url).origin === SITE_ORIGIN;
  } catch {
    return false;
  }
};
const openOutside = (url) => /^https?:\/\//i.test(url) && shell.openExternal(url);

app.setAppUserModelId("com.potatochat.desktop"); // as notificações do Windows saem com o nome e o ícone do app
app.on("second-instance", () => {
  if (!site) return;
  if (site.isMinimized()) site.restore();
  site.focus();
});
if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

function start() {
  // O Widevine (DRM da Netflix e da HBO Max) é baixado na primeira vez; o resto do app não espera por ele.
  widevine = components.whenReady().catch((error) => console.error("Widevine:", error));
  session.defaultSession.setDisplayMediaRequestHandler(shareScreen);
  site = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    icon: ICON,
    title: "Potato Chat",
    backgroundColor: "#111111",
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload-site.js"), autoplayPolicy: "no-user-gesture-required" }
  });
  site.webContents.setUserAgent(`${CHROME_UA} PotatoChatDesktop/${app.getVersion()}`);
  // Arquivos e páginas do próprio site abrem numa janela do app (com a sessão); o resto, no navegador.
  site.webContents.setWindowOpenHandler(({ url }) => {
    if (fromSite(url)) return { action: "allow", overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true } };
    openOutside(url);
    return { action: "deny" };
  });
  site.webContents.on("will-navigate", (event, url) => {
    if (fromSite(url)) return;
    event.preventDefault();
    openOutside(url);
  });
  site.on("closed", () => {
    closeStream();
    site = null;
  });
  site.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) closeStream();
  });
  site.loadURL(SITE);
}

// ---------- transmitir a tela ----------
// O Windows não tem um seletor pronto para o Electron: o app mostra o dele (telas e janelas, com miniatura).
async function shareScreen(request, callback) {
  if (!site || request.frame !== site.webContents.mainFrame || !fromSite(request.frame.url)) return callback({});
  let streams = null; // null = cancelado
  try {
    const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 180 } });
    const id = await pick(sources);
    const video = sources.find((source) => source.id === id);
    // O renderer pede restrictOwnAudio: o loopback do Windows exclui o áudio do próprio app.
    if (video) streams = request.audioRequested && process.platform === "win32" ? { video, audio: "loopback" } : { video };
  } catch (error) {
    console.error("Transmissão:", error);
  }
  callback(streams || {});
}

function pick(sources) {
  return new Promise((resolve) => {
    let chosen = "";
    const win = new BrowserWindow({ parent: site, modal: true, width: 820, height: 560, icon: ICON, title: "Transmitir a tela", backgroundColor: "#16161a", autoHideMenuBar: true });
    const list = sources.map((source) => ({ id: source.id, name: source.name, thumb: source.thumbnail.toDataURL(), screen: source.id.startsWith("screen:") }));
    win.webContents.once("did-finish-load", () => win.webContents.executeJavaScript(`show(${JSON.stringify(list)})`).catch(() => {}));
    // A escolha volta pelo # do endereço: a página do seletor não precisa de ponte nenhuma.
    win.webContents.on("did-navigate-in-page", (event, url) => {
      chosen = decodeURIComponent(new URL(url).hash.slice(1));
      win.close();
    });
    win.on("closed", () => resolve(chosen));
    win.loadFile(path.join(__dirname, "picker.html"));
  });
}

// ---------- Netflix e HBO Max (Batata Watch Party) ----------
// Um WebContentsView dentro do palco: o chat continua ao lado, sem iframe e sem janela separada.
// Um título específico (/watch/…) troca a página; a página inicial não tira a pessoa de onde ela está.
async function openStream(url) {
  if (!streamUrl(url) || !site) return;
  const request = ++streamRequest;
  await widevine;
  if (request !== streamRequest || !site) return;
  streamDismissed = false;
  if (!stream) {
    stream = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, "preload-stream.js"), autoplayPolicy: "no-user-gesture-required", partition: "persist:potato-stream" }
    });
    stream.setBackgroundColor("#000000");
    stream.setVisible(false);
    site.contentView.addChildView(stream);
    stream.webContents.setUserAgent(CHROME_UA);
    stream.webContents.setWindowOpenHandler(({ url }) => {
      if (streamUrl(url)) stream.webContents.loadURL(url).catch(console.error);
      else openOutside(url);
      return { action: "deny" };
    });
    const protectNavigation = (event, target) => {
      if (streamUrl(target)) return;
      event.preventDefault();
      openOutside(target);
    };
    stream.webContents.on("will-navigate", protectNavigation);
    stream.webContents.on("will-redirect", protectNavigation);
    // O papel do addDocumentStartJavaScript do Android: o script de sincronia entra em cada página dos serviços.
    stream.webContents.on("dom-ready", () => {
      if (streamUrl(stream.webContents.getURL())) stream.webContents.executeJavaScript(SYNC).catch(() => {});
    });
  }
  const current = stream.webContents.getURL();
  const wanted = titleId(url);
  if (!current || new URL(current).host !== new URL(url).host || (wanted && wanted !== titleId(current))) stream.webContents.loadURL(url).catch(console.error);
  stream.webContents.setAudioMuted(false);
  site.webContents.send("potato-stream-visible", true);
  layoutStream();
}

function layoutStream() {
  if (!stream || !site) return;
  if (!streamBounds) return stream.setVisible(false);
  const zoom = site.webContents.getZoomFactor();
  const [width, height] = site.getContentSize();
  const x = Math.max(0, Math.round(streamBounds.x * zoom));
  const y = Math.max(0, Math.round(streamBounds.y * zoom));
  const w = Math.min(width - x, Math.round(streamBounds.width * zoom));
  const h = Math.min(height - y, Math.round(streamBounds.height * zoom));
  if (w <= 0 || h <= 0) return stream.setVisible(false);
  stream.setBounds({ x, y, width: w, height: h });
  stream.setVisible(true);
}

function closeStream() {
  ++streamRequest;
  streamBounds = null;
  if (stream) {
    if (site && !site.isDestroyed()) site.contentView.removeChildView(stream);
    stream.webContents.close();
    stream = null;
  }
  if (site && !site.isDestroyed()) site.webContents.send("potato-stream-visible", false);
}

function trustedSite(event) {
  return event.sender === site?.webContents && event.senderFrame === site.webContents.mainFrame && fromSite(event.senderFrame.url);
}

ipcMain.on("potato-stream-bounds", (event, bounds) => {
  if (!trustedSite(event)) return;
  streamBounds = bounds && ["x", "y", "width", "height"].every(key => Number.isFinite(bounds[key]) && bounds[key] >= 0) ? bounds : null;
  layoutStream();
});

ipcMain.on("potato-stream-control", (event, action) => {
  if (!trustedSite(event) || !stream) return;
  if (action === "close") { streamDismissed = true; closeStream(); }
  if (action === "reload") stream.webContents.reload();
  if (action === "back" && stream.webContents.navigationHistory.canGoBack()) stream.webContents.navigationHistory.goBack();
});

// O site manda abrir o serviço e o estado da sala (o mesmo window.PotatoAndroid.postMessage do Android).
ipcMain.on("potato-site", (event, raw) => {
  if (!trustedSite(event) || typeof raw !== "string" || raw.length > 16000) return;
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  if (!message || typeof message !== "object") return;
  if (message.type === "stream-open") openStream(String(message.url || "")).catch(console.error);
  if (message.type === "stream-state") {
    const previous = streamRoom;
    streamRoom = message.room;
    const room = streamRoom;
    const service = room?.now?.source;
    if (room?.visible === false) {
      // Sair da sala para o vídeo somente aqui, sem enviar um pause para a outra pessoa.
      closeStream();
      streamDismissed = false;
      return;
    }
    if ((room?.now && !["netflix", "max"].includes(service)) || (!room?.now && !["netflix", "max"].includes(room?.choosing))) {
      closeStream();
      streamDismissed = false;
      return;
    }
    if (!stream && !streamDismissed && streamUrl(room?.now?.url) && (previous?.visible === false || previous?.now?.uid !== room.now.uid)) openStream(room.now.url).catch(console.error);
    if (stream) stream.webContents.executeJavaScript(`window.__potatoRoom && window.__potatoRoom(${JSON.stringify(JSON.stringify(room ?? null))})`).catch(() => {});
  }
});

// A página da Netflix ou da HBO Max conta o que a pessoa fez no player. Só ela fala com a sala, como no Android.
ipcMain.on("potato-stream", (event, raw) => {
  if (event.sender !== stream?.webContents || event.senderFrame !== stream.webContents.mainFrame || !streamUrl(event.senderFrame.url)) return;
  if (typeof raw !== "string" || raw.length > 4000) return;
  site?.webContents.executeJavaScript(`window.potatoStream && window.potatoStream(${JSON.stringify(raw)})`).catch(() => {});
});
