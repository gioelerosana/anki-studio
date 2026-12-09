/*
 * Navigazione minima basata sull'hash (#/study/123).
 *
 * Perché l'hash e non la History API: la PWA installata su iPad non ha barra
 * degli indirizzi né tasto indietro, ma un ricaricamento (o iPadOS che
 * riapre l'app dopo averla sospesa) deve riportare sulla stessa schermata.
 * L'hash non arriva mai al server, quindi il backend e il service worker servono
 * sempre la stessa shell.
 */
import { useSyncExternalStore } from 'react';

export type Route =
  | { name: 'decks' }
  | { name: 'study'; deckId: number }
  | { name: 'add'; deckId: number | null }
  | { name: 'settings'; section?: SettingsSection; deckId?: number }
  | { name: 'remote' }
  | { name: 'library' }
  /** «Collega un dispositivo»: il codice della TV (dal QR lo prende app/link.ts, mai dall'hash). */
  | { name: 'link' }
  /** Consenso a un'app che si collega al server MCP con OAuth (la richiesta la prende app/authorize.ts). */
  | { name: 'authorize' };

/** Sezioni delle impostazioni (#/settings/<sezione>); `decks` può aprire un mazzo (#/settings/decks/123). */
export const SETTINGS_SECTIONS = ['decks', 'appearance', 'sync', 'agents', 'remote', 'devices', 'account', 'shortcuts', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

function isSettingsSection(value: string | undefined): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value ?? '');
}

export function parseRoute(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(query);
  if (parts[0] === 'study' && /^\d+$/.test(parts[1] ?? '')) return { name: 'study', deckId: Number(parts[1]) };
  if (parts[0] === 'add') {
    const deck = params.get('deck');
    return { name: 'add', deckId: deck && /^\d+$/.test(deck) ? Number(deck) : null };
  }
  if (parts[0] === 'settings') {
    if (!isSettingsSection(parts[1])) return { name: 'settings' };
    const deck = parts[1] === 'decks' && /^\d+$/.test(parts[2] ?? '') ? Number(parts[2]) : undefined;
    return deck ? { name: 'settings', section: 'decks', deckId: deck } : { name: 'settings', section: parts[1] };
  }
  if (parts[0] === 'remote') return { name: 'remote' };
  if (parts[0] === 'library') return { name: 'library' };
  if (parts[0] === 'link') return { name: 'link' };
  if (parts[0] === 'authorize') return { name: 'authorize' };
  return { name: 'decks' };
}

export function routeToHash(route: Route): string {
  switch (route.name) {
    case 'study':
      return `#/study/${route.deckId}`;
    case 'add':
      return route.deckId ? `#/add?deck=${route.deckId}` : '#/add';
    case 'settings':
      if (!route.section) return '#/settings';
      return route.section === 'decks' && route.deckId ? `#/settings/decks/${route.deckId}` : `#/settings/${route.section}`;
    case 'remote':
      return '#/remote';
    case 'library':
      return '#/library';
    case 'link':
      return '#/link';
    case 'authorize':
      return '#/authorize';
    default:
      return '#/';
  }
}

export function navigate(route: Route, { replace = false } = {}): void {
  const hash = routeToHash(route);
  if (window.location.hash === hash) return;
  if (replace) window.history.replaceState(null, '', hash);
  else window.history.pushState(null, '', hash);
  // pushState/replaceState non emettono hashchange: lo notifichiamo noi.
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
  };
}

/**
 * La schermata a cui porta il pulsante «indietro» in alto a sinistra di ogni schermata (lo
 * stesso che fa il tasto indietro di Android, native/android.ts); null sui mazzi, che sono la
 * home. Non è la cronologia: dopo il login con Authentik la cronologia passa da pagine che
 * non sono dell'app.
 */
export function parentRoute(route: Route): Route | null {
  switch (route.name) {
    case 'decks':
      return null;
    case 'add':
      return route.deckId ? { name: 'study', deckId: route.deckId } : { name: 'decks' };
    case 'link':
      return { name: 'settings', section: 'devices' };
    case 'authorize':
      return { name: 'settings', section: 'agents' };
    default:
      return { name: 'decks' };
  }
}

const getHash = () => window.location.hash;

export function currentRoute(): Route {
  return parseRoute(getHash());
}

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribe, getHash));
}
