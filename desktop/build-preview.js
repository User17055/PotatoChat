// Instalador de teste: não usa a conta EVS nem assina o Widevine.
// O build de produção continua exigindo VMP em `npm run dist`.
const { build } = require("electron-builder");
const { build: config } = require("./package.json");

console.log("Versão de teste sem assinatura VMP: Netflix/HBO Max podem recusar a reprodução.");
build({
  win: ["nsis"],
  config: { ...config, afterPack: null, artifactName: "Potato-Chat-${version}-Windows-teste.${ext}" }
}).catch(error => { console.error(error); process.exitCode = 1; });
