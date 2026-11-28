/*
 * Prepara `www/` prima di `cap sync`: la pagina d'errore (offline.html) è un file statico
 * dentro l'APK e non sa per quale server è stato compilato. Questo script le scrive accanto
 * `config.js` con l'origine del server, la stessa che capacitor.config.ts mette in `server.url`.
 */
import { writeFileSync } from 'node:fs';

const raw = process.env.ANKI_SERVER_URL || 'https://anki.jshep.xyz';
const url = new URL(raw);
if (url.protocol !== 'https:') {
  console.error(`ANKI_SERVER_URL deve essere https:// (è ${raw})`);
  process.exit(1);
}

const target = new URL('../www/config.js', import.meta.url);
writeFileSync(
  target,
  `// Generato da scripts/prepare-www.mjs: non modificare a mano.\nwindow.ANKI_SERVER_URL = ${JSON.stringify(url.origin + '/')};\n`,
);
console.log(`www/config.js → ${url.origin}/`);
