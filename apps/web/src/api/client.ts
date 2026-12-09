/*
 * Client dell'API. Stessa origine della PWA (/api): in sviluppo ci pensa il
 * proxy di Vite, in produzione lo stesso processo dell'API serve anche la PWA
 * (backend/app/web.py).
 *
 * Niente token: l'accesso è il cookie di sessione HttpOnly che il backend imposta
 * dopo il login su Authentik (app/auth.tsx). Un 401 vuol dire sessione scaduta.
 */
import type {
  ApiToken,
  ApiTokenCreated,
  OAuthDecision,
  OAuthGrant,
  OAuthRequestInfo,
  AuthLogout,
  AuthUser,
  CardPreview,
  LinkedDevice,
  PairingCreated,
  PairingInfo,
  PairingPoll,
  DeckDeleteOut,
  DeckInfo,
  DeckNode,
  DeckOptions,
  DeckOptionsInput,
  MediaUpload,
  MediaUploadResult,
  NoteSearchResult,
  OperationList,
  NoteTagsResult,
  RemoteBridgeInput,
  RemoteBridgeStatus,
  Stats,
  Note,
  Notetype,
  Rating,
  StudyState,
  SyncResult,
  SyncStatus,
  TodayStats,
  TokenScope,
  TypedAnswer,
  UndoOut,
} from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Secondi da aspettare (header Retry-After dei 429 e dei 503), se il server li indica. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

const unauthorizedListeners = new Set<() => void>();

/** Chiamato a ogni 401 dell'API: la sessione è scaduta o è stata chiusa. */
export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) unauthorizedListeners.forEach((l) => l());
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const data = (await res.json()) as { detail?: unknown };
      if (typeof data.detail === 'string') detail = data.detail;
      // validazione di FastAPI (422): `detail` è un elenco di {msg, loc}
      else if (Array.isArray(data.detail)) {
        const msgs = data.detail.map((d: unknown) => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : '')).filter(Boolean);
        if (msgs.length > 0) detail = msgs.join('; ');
      }
    } catch {
      // risposta non JSON
    }
    const retry = Number(res.headers.get('Retry-After'));
    throw new ApiError(res.status, detail, Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const api = {
  me: () => request<AuthUser>('GET', '/auth/me'),
  logout: () => request<AuthLogout>('POST', '/auth/logout'),

  /* ---- collegamento di una Smart TV con un codice (backend/app/devices.py) ---- */
  /** La TV: nuova richiesta, con il codice da mostrare e il segreto per `pairPoll`. */
  pairStart: () => request<PairingCreated>('POST', '/auth/pair'),
  /** La TV: com'è andata. Se `approved`, la risposta ha già impostato il cookie di sessione. */
  pairPoll: (secret: string) => request<PairingPoll>('POST', '/auth/pair/poll', { secret }),
  /** Il telefono: chi chiede di entrare con questo codice (404 se sbagliato o scaduto). */
  pairLookup: (code: string) => request<PairingInfo>('POST', '/auth/pair/lookup', { code }),
  pairApprove: (code: string, requestId: string) =>
    request<void>('POST', '/auth/pair/approve', { code, request_id: requestId }),
  pairReject: (code: string, requestId: string) =>
    request<void>('POST', '/auth/pair/reject', { code, request_id: requestId }),
  devices: () => request<LinkedDevice[]>('GET', '/devices'),
  /** Scollega: da subito quel dispositivo torna alla schermata del codice. */
  revokeDevice: (id: string) => request<void>('DELETE', `/devices/${encodeURIComponent(id)}`),

  decks: () => request<DeckNode[]>('GET', '/decks'),
  todayStats: () => request<TodayStats>('GET', '/stats/today'),
  deckInfo: (deckId: number) => request<DeckInfo>('GET', `/decks/${deckId}`),
  /** Elimina il mazzo con sottomazzi e carte, come Anki desktop. Solo dalla sessione; chiedi sempre conferma. */
  deleteDeck: (deckId: number) => request<DeckDeleteOut>('DELETE', `/decks/${deckId}`),

  study: (deckId: number) => request<StudyState>('GET', `/decks/${deckId}/study`),
  answer: (deckId: number, cardId: number, rating: Rating, timeTakenMs: number) =>
    request<StudyState>('POST', `/decks/${deckId}/study/answer`, {
      card_id: cardId,
      rating,
      time_taken_ms: timeTakenMs,
    }),
  undo: (deckId: number) => request<StudyState>('POST', `/decks/${deckId}/study/undo`),
  bury: (cardId: number) => request<void>('POST', `/cards/${cardId}/bury`),
  suspend: (cardId: number) => request<void>('POST', `/cards/${cardId}/suspend`),
  /** Come bury/suspend, ma risponde direttamente con la carta successiva del mazzo. */
  buryAndNext: (cardId: number, deckId: number) =>
    request<StudyState>('POST', `/cards/${cardId}/bury?deck_id=${deckId}`),
  suspendAndNext: (cardId: number, deckId: number) =>
    request<StudyState>('POST', `/cards/${cardId}/suspend?deck_id=${deckId}`),
  /** Confronta la risposta digitata ({{type:Campo}}) come Anki e restituisce il retro. */
  typeAnswer: (cardId: number, typed: string) =>
    request<TypedAnswer>('POST', `/cards/${cardId}/type-answer`, { typed }),
  flag: (cardId: number, flag: number) => request<void>('POST', `/cards/${cardId}/flag`, { flag }),

  notetypes: () => request<Notetype[]>('GET', '/notetypes'),
  createNote: (input: { deck_id: number; notetype_id: number; fields: Record<string, string>; tags?: string[] }) =>
    request<Note>('POST', '/notes', input),
  note: (id: number) => request<Note>('GET', `/notes/${id}`),
  updateNote: (id: number, patch: { fields?: Record<string, string>; tags?: string[] }) =>
    request<Note>('PATCH', `/notes/${id}`, patch),

  /** Ricerca con la sintassi di Anki (`deck:… tag:… is:due`), dalla nota modificata più di recente. */
  searchNotes: (q: string, limit = 50, offset = 0) =>
    request<NoteSearchResult>(
      'GET',
      `/search/notes?${new URLSearchParams({ q, limit: String(limit), offset: String(offset) })}`,
    ),
  tags: () => request<string[]>('GET', '/tags'),
  stats: (deckId?: number, days = 30) =>
    request<Stats>(
      'GET',
      `/stats?${new URLSearchParams({ days: String(days), ...(deckId !== undefined ? { deck_id: String(deckId) } : {}) })}`,
    ),
  deckOptions: (deckId: number) => request<DeckOptions>('GET', `/decks/${deckId}/options`),
  /** Salva preset (condiviso con gli altri mazzi che lo usano), limiti del mazzo e opzioni della collezione. */
  saveDeckOptions: (deckId: number, input: DeckOptionsInput) =>
    request<DeckOptions>('PUT', `/decks/${deckId}/options`, input),
  /** "Studia altre N carte oggi" sul mazzo; risponde con la carta successiva. */
  extendLimits: (deckId: number, extra: { new?: number; review?: number }) =>
    request<StudyState>('POST', `/decks/${deckId}/extend-limits`, extra),

  syncStatus: () => request<SyncStatus>('GET', '/sync'),
  syncLogin: (username: string, password: string) => request<void>('POST', '/sync/login', { username, password }),
  syncLogout: () => request<void>('POST', '/sync/logout'),
  sync: () => request<SyncResult>('POST', '/sync'),
  fullSync: (direction: 'upload' | 'download') => request<SyncResult>('POST', '/sync/full', { direction }),

  /* ---- hub: libreria, token, diario delle operazioni degli agenti (docs/PIANO-HUB.md) ---- */
  /** Diario delle operazioni degli agenti, dalla più recente. */
  operations: (limit = 50) => request<OperationList>('GET', `/hub/operations?${new URLSearchParams({ limit: String(limit) })}`),
  /** Annulla un'operazione: cancella le note create, ripristina quelle modificate, salta quelle toccate nel frattempo. 409 se già annullata. */
  undoOperation: (id: string) => request<UndoOut>('POST', `/hub/operations/${encodeURIComponent(id)}/undo`),
  cardPreview: (cardId: number) => request<CardPreview>('GET', `/cards/${cardId}/preview`),
  moveNote: (id: number, deckId: number) => request<Note>('POST', `/notes/${id}/move`, { deck_id: deckId }),
  /** Cancella la nota con le sue carte. Solo dalla sessione della PWA; chiedi sempre conferma. */
  deleteNote: (id: number) => request<void>('DELETE', `/notes/${id}`),
  editNoteTags: (noteIds: number[], change: { add?: string[]; remove?: string[] }) =>
    request<NoteTagsResult>('POST', '/notes/tags', { note_ids: noteIds, add: change.add ?? [], remove: change.remove ?? [] }),

  /** Carica un'immagine, un audio o un video breve nei media della collezione (base64, max 10 MB). */
  uploadMedia: (file: MediaUpload) => request<MediaUploadResult>('POST', '/media', file),

  /** Token per gli agenti (solo dalla sessione). Il token in chiaro si vede alla creazione e basta. */
  tokens: () => request<ApiToken[]>('GET', '/tokens'),
  createToken: (input: { name: string; scope?: TokenScope }) =>
    request<ApiTokenCreated>('POST', '/tokens', input),
  updateToken: (id: string, patch: { scope?: TokenScope }) =>
    request<ApiToken>('PATCH', `/tokens/${id}`, patch),
  deleteToken: (id: string) => request<void>('DELETE', `/tokens/${id}`),

  /* ---- app collegate con OAuth al server MCP (solo dalla sessione di una persona) ---- */
  oauthRequest: (id: string) => request<OAuthRequestInfo>('GET', `/oauth/requests/${encodeURIComponent(id)}`),
  oauthApprove: (id: string) => request<OAuthDecision>('POST', `/oauth/requests/${encodeURIComponent(id)}/approve`),
  oauthReject: (id: string) => request<OAuthDecision>('POST', `/oauth/requests/${encodeURIComponent(id)}/reject`),
  oauthGrants: () => request<OAuthGrant[]>('GET', '/oauth/grants'),
  revokeOAuthGrant: (id: string) => request<void>('DELETE', `/oauth/grants/${id}`),

  /** Ponte del telecomando: solo nell'app desktop (la chiave la aggiunge Electron). */
  remoteBridge: () => request<RemoteBridgeStatus>('GET', '/desktop/remote-bridge'),
  configureRemoteBridge: (input: RemoteBridgeInput) =>
    request<RemoteBridgeStatus>('PUT', '/desktop/remote-bridge', input),
  forgetRemoteBridge: () => request<RemoteBridgeStatus>('DELETE', '/desktop/remote-bridge'),
};
