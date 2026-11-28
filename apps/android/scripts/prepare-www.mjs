/*
 * Prepara `www/` (il webDir di Capacitor) prima di `cap sync`, dai file di `www-src/`.
 *
 * La pagina d'errore (offline.html) sta dentro l'APK e deve sapere per quale server è stato
 * compilato, per il pulsante «Riprova». Non può caricarlo da un file accanto: Capacitor, con
 * server.url, serve dall'APK solo la pagina d'errore stessa (le altre richieste a
 * https://localhost andrebbero in rete). Quindi l'indirizzo si scrive dentro la pagina, al posto
 * di __ANKI_SERVER_URL__: è l'origine che capacitor.config.ts mette in `server.url`.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const raw = process.env.ANKI_SERVER_URL || 'https://anki.jshep.xyz';
const url = new URL(raw);
if (url.protocol !== 'https:') {
  console.error(`ANKI_SERVER_URL deve essere https:// (è ${raw})`);
  process.exit(1);
}
// letterale JavaScript dentro <script>: niente `<` che possa chiudere il tag
const literal = JSON.stringify(`${url.origin}/`).replace(/</g, '\\u003c');

const source = new URL('../www-src/', import.meta.url);
const target = new URL('../www/', import.meta.url);
rmSync(target, { recursive: true, force: true });
mkdirSync(target);
for (const name of readdirSync(source)) {
  const text = readFileSync(new URL(name, source), 'utf8');
  if (name.endsWith('.html') && !text.includes('__ANKI_SERVER_URL__')) {
    console.error(`www-src/${name}: manca __ANKI_SERVER_URL__`);
    process.exit(1);
  }
  writeFileSync(new URL(name, target), text.replaceAll('__ANKI_SERVER_URL__', literal));
}
console.log(`www/ → ${url.origin}/`);
