// Teste local: usa a ponte e a sincronia reais, sem contas nem comandos na sala publicada.
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { app, BrowserWindow, session } = require("electron");
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "potato-integrated-")));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, timeout = 20000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await check(); if (result) return result; await sleep(80); }
  throw new Error("Timeout: " + check);
};
const fixture = `<!doctype html><style>body{margin:0;color:white;background:#151515;font:16px system-ui}.hidden{display:none!important}#watch-stage{position:relative;width:70vw;height:70vh}aside{position:absolute;left:72vw;top:0} .modal{position:fixed;inset:0;z-index:50;background:#444}</style>
  <div id="watch-stage"></div><aside>Conversa <input placeholder="Mensagem"></aside><div class="modal hidden">Confirmação</div>
  <script>window.messages=[];window.potatoStream=raw=>{const m=JSON.parse(raw);messages.push(m);if(m.type==='hello') PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room:window.room}));};</script>`;
const service = `<!doctype html><title>Filme de teste | Netflix</title><video></video><script>
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
  const ctx=canvas.getContext('2d');setInterval(()=>{ctx.fillStyle='#253854';ctx.fillRect(0,0,640,360);ctx.fillStyle='white';ctx.font='28px sans-serif';ctx.fillText('Watch Party integrada',50,100)},100);
  document.querySelector('video').srcObject=canvas.captureStream(10);
  window.netflix={appContext:{state:{playerApp:{getAPI:()=>({videoPlayer:{getAllPlayerSessionIds:()=>['watch-test'],getVideoPlayerBySessionId:()=>({seek:ms=>window.lastSeek=ms,play:()=>document.querySelector('video').play(),pause:()=>document.querySelector('video').pause()})}})}}}};
  </script>`;
const server = http.createServer((_req, res) => { res.setHeader("Content-Type", "text/html"); res.end(fixture); });
server.listen(0, "127.0.0.1", () => {
  process.env.POTATO_SITE = `http://127.0.0.1:${server.address().port}/`;
  require("./main.js");
  app.whenReady().then(run).catch(error => { console.error(error); server.close(); app.exit(1); });
});
async function run() {
  const streamSession = session.fromPartition("persist:potato-stream");
  await streamSession.protocol.handle("https", () => new Response(service, { headers: { "Content-Type": "text/html" } }));
  const site = await until(() => BrowserWindow.getAllWindows()[0]);
  const js = code => site.webContents.executeJavaScript(code, true);
  await until(() => js("!!window.PotatoAndroid && !!document.querySelector('#watch-stage')").catch(() => false));
  const room = { now: { source: "netflix", url: "https://www.netflix.com/watch/12345", uid: "test-1" }, position: 0, updatedAt: Date.now(), playing: false, choosing: "home", visible: true, offset: 0 };
  await js(`window.room=${JSON.stringify(room)}; PotatoAndroid.postMessage(JSON.stringify({type:'stream-open',url:room.now.url})); PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room}));`);
  const view = await until(() => site.contentView.children.find(v => v.webContents && v.webContents !== site.webContents));
  await until(() => js("messages.some(m=>m.type==='hello')"));
  await until(() => view.getVisible()).catch(async error => {
    console.error("view", view.webContents.getURL(), view.getBounds());
    console.error(await js(`JSON.stringify({panel:document.querySelector('#watch-desktop')?.outerHTML,rect:document.querySelector('#watch-desktop-surface')?.getBoundingClientRect().toJSON(),top:document.elementFromPoint(200,200)?.outerHTML,visible:document.querySelector('#watch-desktop-surface')?.checkVisibility()})`));
    throw error;
  });
  assert.equal(BrowserWindow.getAllWindows().length, 1, "O serviço deve ficar na mesma janela do chat");
  assert.match(view.webContents.getURL(), /netflix.com\/watch\/12345/);
  const bounds = view.getBounds();
  const expected = await js("(()=>{const r=document.querySelector('#watch-desktop-surface').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()");
  for (const key of Object.keys(bounds)) assert.ok(Math.abs(bounds[key] - expected[key]) <= 1, key);
  await js("document.querySelector('.modal').classList.remove('hidden')");
  await until(() => !view.getVisible());
  await js("document.querySelector('.modal').classList.add('hidden')");
  await until(() => view.getVisible());
  site.setSize(1000, 700);
  await until(() => view.getBounds().width < bounds.width);
  await js("document.querySelector('aside input').focus();document.querySelector('aside input').value='Chat continua acessível'");
  assert.equal(await js("document.activeElement.tagName"), "INPUT");
  await view.webContents.executeJavaScript(`window.PotatoStream.postMessage(JSON.stringify({type:'action',op:'pause',position:15}));`);
  await until(() => js("messages.some(m=>m.op==='pause'&&m.position===15)"));
  assert.equal(await view.webContents.executeJavaScript("typeof window.__potatoRoom"), "function");
  // A faixa sintética segue play/pause da sala sem propagar o pause aplicado pelo próprio app.
  await js("room.playing=true; room.updatedAt=Date.now(); PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room}))");
  await until(() => view.webContents.executeJavaScript("!document.querySelector('video').paused"));
  await js("room.playing=false; PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room}))");
  await until(() => view.webContents.executeJavaScript("document.querySelector('video').paused"));
  await js("room.position=45; PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room}))");
  await until(() => view.webContents.executeJavaScript("window.lastSeek===45000"));
  // Os dois papéis e a atualização parcial devem continuar negociando vídeo.
  for (const file of ["../public/app.js", "../versao-php/site/app.js"]) {
    const source = fs.readFileSync(path.join(__dirname, file), "utf8");
    const prefer = source.slice(source.indexOf("function preferH264("), source.indexOf("function attach(slot)"));
    const results = await js(`(async()=>{${prefer}
      const result=[];
      for(const who of ['caller','callee','both','none']) {
        const a=new RTCPeerConnection({iceServers:[]}),b=new RTCPeerConnection({iceServers:[]});
        try {
          const slots=['audio','video','video','audio'].map(k=>a.addTransceiver(k,{direction:'sendrecv'}));
          if(who==='caller'||who==='both') preferH264(slots[2]);
          await a.setLocalDescription(await a.createOffer());await b.setRemoteDescription(a.localDescription);
          b.getTransceivers().forEach(t=>t.direction='sendrecv');
          if(who==='callee'||who==='both') preferH264(b.getTransceivers()[2]);
          await b.setLocalDescription(await b.createAnswer());await a.setRemoteDescription(b.localDescription);
          const screen=b.localDescription.sdp.split('m=video')[2];
          const pt=screen.split('\\r\\n')[0].trim().split(/\\s+/)[2];
          result.push({who,codec:screen.match(new RegExp('a=rtpmap:'+pt+' ([^\\r]+)'))?.[1]});
        }finally{a.close();b.close()}
      }return result;})()`);
    console.log(file, results);
    assert.match(results.find(r => r.who === "both").codec, /H264/i);
    assert.ok(results.every(r => r.codec));
  }
  // Controle positivo: primeiro mede o som do próprio app no loopback comum, depois pede sua exclusão.
  await js(`window.toneContext=new AudioContext();window.tone=toneContext.createOscillator();const gain=toneContext.createGain();gain.gain.value=.08;tone.connect(gain).connect(toneContext.destination);tone.start();toneContext.resume();`);
  const capture = async restrict => {
    const result = js(`(async()=>{const media=await navigator.mediaDevices.getDisplayMedia({video:true,audio:${restrict ? '{restrictOwnAudio:true}' : 'true'}});
      try { const ctx=new AudioContext();await ctx.resume();const analyser=ctx.createAnalyser();ctx.createMediaStreamSource(media).connect(analyser);
        const samples=new Float32Array(analyser.fftSize);let rms=0;
        for(let i=0;i<15;i++){await new Promise(r=>setTimeout(r,100));analyser.getFloatTimeDomainData(samples);rms=Math.max(rms,Math.sqrt(samples.reduce((s,v)=>s+v*v,0)/samples.length));}
        const settings=media.getAudioTracks()[0]?.getSettings();await ctx.close();return {rms,settings,kinds:media.getTracks().map(t=>t.kind)};
      }finally{media.getTracks().forEach(t=>t.stop())}})()`);
    const picker = await until(() => BrowserWindow.getAllWindows().find(win => win !== site));
    await until(() => picker.webContents.executeJavaScript("!!document.querySelector('#screens button.source')").catch(() => false));
    await picker.webContents.executeJavaScript("setTimeout(()=>document.querySelector('#screens button.source').click(),50); true");
    return result;
  };
  const loopback = await capture(false), excluded = await capture(true);
  await js("tone.stop();toneContext.close()");
  console.log("audio", { loopback, excluded });
  assert.ok(excluded.kinds.includes("audio"));
  assert.equal(excluded.settings.restrictOwnAudio, true);
  if (loopback.rms > .005) assert.ok(excluded.rms < loopback.rms * .2, "O áudio do próprio app deve ficar fora da transmissão");
  else console.log("Áudio sem saída detectável: exclusão acústica não pôde ser medida neste ambiente.");
  const streamContents = view.webContents;
  await js("room.visible=false; PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room}))");
  await until(() => streamContents.isDestroyed());
  await until(() => js("document.querySelector('#watch-desktop').hidden"));
  await js("room.visible=true; PotatoAndroid.postMessage(JSON.stringify({type:'stream-state',room}))");
  const reopened = await until(() => site.contentView.children.find(v => v.webContents && v.webContents !== site.webContents));
  const reopenedContents = reopened.webContents;
  await until(() => reopened.getVisible());
  await until(() => !reopenedContents.isLoading() && reopenedContents.executeJavaScript("window.__potatoStreamReady === true"));
  await js("document.querySelector('#watch-desktop button:last-child').click()");
  await until(() => reopenedContents.isDestroyed());
  console.log("ok: player integrado, chat, modal, redimensionamento, ponte, play/pause/seek, codecs, áudio e reentrada");
  await streamSession.protocol.unhandle("https");
  server.close();
  app.exit(0);
}
