/*
 * Versione dell'APK: versionName per le persone, versionCode per Android, che installa un
 * aggiornamento solo se il codice sale.
 *
 * - Tag `vAA.V.M` (la numerazione dell'immagine, README «Numerazione»): versionName `AA.V.M`,
 *   versionCode `AA·1 000 000 + V·10 000 + M·100 + 99`. Le pre-release `vAA.V.M-rc.N` usano N al
 *   posto di 99, così `26.0.1-rc.2` (26000102) viene prima di `26.0.1` (26000199) e dopo
 *   `26.0.0` (26000099). V e M fino a 99, N da 1 a 98.
 * - Ogni altra build (PR, main, avvio manuale) è una build di prova, con l'id `.debug`:
 *   versionName `<package.json>-dev.<run>.g<commit>`, versionCode il numero della run, che
 *   sale a ogni esecuzione del workflow.
 *
 * Da riga di comando legge l'ambiente di GitHub Actions e scrive righe `NOME=valore` da
 * aggiungere a $GITHUB_ENV.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// niente zeri iniziali: v26.02.04 e v26.2.4 darebbero lo stesso versionCode
const TAG = /^v(\d{2})\.(0|[1-9]\d?)\.(0|[1-9]\d?)(?:-rc\.([1-9]\d?))?$/;

/**
 * @param {{ refType?: string, refName?: string, runNumber?: string | number, sha?: string, packageVersion: string }} input
 * @returns {{ name: string, code: number, release: boolean }}
 */
export function androidVersion({ refType, refName, runNumber, sha, packageVersion }) {
  if (refType === 'tag') {
    const match = TAG.exec(refName ?? '');
    if (!match) throw new Error(`il tag ${refName} non è vAA.V.M o vAA.V.M-rc.N`);
    const [year, major, minor] = match.slice(1, 4).map(Number);
    const rc = match[4] === undefined ? null : Number(match[4]);
    if (rc !== null && rc > 98) throw new Error(`rc.${rc}: le pre-release vanno da rc.1 a rc.98`);
    return {
      name: `${year}.${major}.${minor}${rc === null ? '' : `-rc.${rc}`}`,
      code: year * 1_000_000 + major * 10_000 + minor * 100 + (rc ?? 99),
      release: true,
    };
  }
  const run = Number(runNumber ?? 1);
  if (!Number.isInteger(run) || run < 1) throw new Error(`numero di run non valido: ${runNumber}`);
  const commit = sha ? `.g${sha.slice(0, 7)}` : '';
  return { name: `${packageVersion}-dev.${run}${commit}`, code: run, release: false };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  try {
    const version = androidVersion({
      refType: process.env.GITHUB_REF_TYPE,
      refName: process.env.GITHUB_REF_NAME,
      runNumber: process.env.GITHUB_RUN_NUMBER,
      sha: process.env.GITHUB_SHA,
      packageVersion: pkg.version,
    });
    console.log(`ANKI_ANDROID_VERSION_NAME=${version.name}`);
    console.log(`ANKI_ANDROID_VERSION_CODE=${version.code}`);
    console.log(`ANKI_ANDROID_RELEASE=${version.release}`);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
