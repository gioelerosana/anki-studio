/*
 * Tipi dell'API del backend. Specchio di backend/app/schemas.py:
 * se cambi uno, aggiorna l'altro (contratto documentato in backend/README.md).
 */

export interface Counts {
  new: number;
  learning: number;
  review: number;
}

export interface DeckNode {
  id: number;
  name: string;
  full_name: string;
  level: number;
  collapsed: boolean;
  counts: Counts;
  children: DeckNode[];
}

/** Cosa contiene un mazzo, sottomazzi compresi (per la conferma prima di eliminarlo). */
export interface DeckInfo {
  id: number;
  full_name: string;
  /** Filtrato: eliminandolo le carte tornano ai mazzi d'origine, non si cancella nulla. */
  filtered: boolean;
  subdecks: number;
  cards: number;
  notes: number;
}

export interface DeckDeleteOut {
  deleted_cards: number;
  deleted_decks: number;
}

export interface AvItem {
  type: 'sound' | 'tts';
  url?: string | null;
  text?: string | null;
  lang?: string | null;
  speed?: number | null;
}

export interface StudyCard {
  card_id: number;
  note_id: number;
  deck_id: number;
  queue: 'new' | 'learning' | 'review';
  question_html: string;
  answer_html: string;
  css: string;
  card_class: string;
  question_av: AvItem[];
  answer_av: AvItem[];
  autoplay: boolean;
  /** Intervalli dei 4 pulsanti: [Di nuovo, Difficile, Bene, Facile]. */
  button_labels: string[];
  flag: number;
  tags: string[];
}

export interface StudyState {
  done: boolean;
  counts: Counts;
  card: StudyCard | null;
  /** Nome completo del mazzo, es. "Lingue::Spagnolo::Verbi". */
  deck_name?: string | null;
  /** Cosa annullerebbe «Annulla», già tradotto (es. "Rispondi alla carta"); null = niente da annullare. */
  undo_label?: string | null;
}

export interface TypedAnswer {
  /** Retro della carta con il confronto colorato al posto di [[type:…]] (classi typeGood/typeBad/typeMissed). */
  answer_html: string;
}

export type Rating = 1 | 2 | 3 | 4;

/* ---- telecomando (backend/app/remote.py, WebSocket /api/remote) ---- */

/**
 * Cosa mostra lo schermo (la PWA sul computer): il telefono lo usa per disegnare i pulsanti.
 * `view`: `decks` = elenco dei mazzi (il telefono ne apre uno), `study` = studio (tutti gli
 * altri campi), `other` = un'altra schermata, che il telefono non cambia.
 */
export interface RemoteScreenState {
  view: 'decks' | 'study' | 'other';
  deck_id: number | null;
  deck_name: string;
  done: boolean;
  card_id: number | null;
  revealed: boolean;
  queue: StudyCard['queue'] | null;
  counts: Counts | null;
  /** Come StudyCard.button_labels: [Di nuovo, Difficile, Bene, Facile]. */
  button_labels: string[];
  has_audio: boolean;
  /** La pagina non ha ancora ricevuto un clic: il browser blocca audio e voce. */
  audio_blocked: boolean;
  /** Flag della carta mostrata, 0 = nessuno. */
  flag: number;
  can_undo: boolean;
  /** Una risposta è in viaggio verso il backend. */
  busy: boolean;
  /** Da dove studia lo schermo: la PWA in un browser o l'app desktop (attraverso il ponte). */
  source?: 'browser' | 'desktop';
  /**
   * Solo con `view == 'decks'`: i mazzi come li vede lo schermo (al massimo 2000). Il telefono
   * li preferisce a /api/decks del server, che per l'app desktop può essere indietro.
   */
  decks?: RemoteDeck[] | null;
}

/** Un mazzo nello stato dello schermo: `name` è l'ultimo pezzo del nome, come DeckNode.name. */
export interface RemoteDeck {
  id: number;
  name: string;
  counts: Counts;
  children: RemoteDeck[];
}

/** Un tasto premuto sul telefono. `card_id`: lo schermo lo esegue solo se la carta è ancora quella. */
export interface RemoteCommand {
  action: 'reveal' | 'answer' | 'undo' | 'replay' | 'bury' | 'suspend' | 'flag' | 'open_deck' | 'close';
  rating?: Rating | null;
  /** Solo per `flag`: 1–7, 0 = togli (lo stesso flag di nuovo lo toglie). */
  flag?: number | null;
  card_id?: number | null;
  /** Solo per `open_deck`: il mazzo da aprire sullo schermo (`close` torna ai mazzi). */
  deck_id?: number | null;
}

/** Dal server: `state` al telefono, `command` e `remotes` alla schermata di studio. */
export type RemoteServerMessage =
  | { type: 'state'; screen: RemoteScreenState | null }
  | { type: 'command'; command: RemoteCommand }
  | { type: 'remotes'; count: number }
  | { type: 'pong' };

export interface NotetypeField {
  name: string;
  ord: number;
}

export interface Notetype {
  id: number;
  name: string;
  is_cloze: boolean;
  fields: NotetypeField[];
}

export interface Note {
  id: number;
  notetype_id: number;
  fields: Record<string, string>;
  tags: string[];
  card_ids: number[];
  /** Solo nella risposta di `PATCH /notes/{id}` quando la modifica di un agente ha cambiato qualcosa: id dell'operazione annullabile. */
  operation_id?: string | null;
}

export interface SyncResult {
  outcome:
    | 'no_changes'
    | 'synced'
    | 'full_download'
    | 'full_upload'
    | 'full_sync_required'
    | 'not_logged_in'
    | 'error';
  finished_at: number;
  server_message: string;
  error: string | null;
  /** network = offline (riprova da sola), auth = serve un nuovo login, server = AnkiWeb ha rifiutato, refused = bloccata per non perdere dati. */
  error_kind?: 'network' | 'auth' | 'server' | 'refused' | 'other' | null;
}

export interface SyncProgress {
  kind: 'full_sync' | 'normal_sync';
  /** full_sync: byte trasferiti / totali (total = 0 finché non è noto). */
  transferred?: number | null;
  total?: number | null;
  /** normal_sync: testi già tradotti da Anki. */
  stage?: string | null;
  added?: string | null;
  removed?: string | null;
}

/*
 * I campi opzionali da `running` in giù arrivano con il consolidamento del backend
 * (sync in background): la PWA funziona anche con un backend che non li manda.
 */
export interface SyncStatus {
  logged_in: boolean;
  username: string | null;
  last_result: SyncResult | null;
  media: { active: boolean; checked?: string; added?: string; removed?: string; error: string | null };
  running?: 'normal' | 'full_upload' | 'full_download' | null;
  running_since?: number | null;
  progress?: SyncProgress | null;
  /** L'ultima sync ha trovato un conflitto: serve /sync/full (la sync automatica non lo risolve). */
  full_sync_required?: boolean;
  /** Server di sync configurato (null = AnkiWeb). */
  endpoint?: string | null;
  /** La chiave salvata è di un altro server: serve un nuovo login. */
  endpoint_mismatch?: boolean;
  next_auto_sync_at?: number | null;
  auto_sync_failures?: number;
}

export interface TodayStats {
  reviews: number;
  seconds: number;
  again: number;
  summary: string;
}

export interface NoteSearchItem {
  id: number;
  notetype_id: number;
  notetype_name: string;
  /** Campo di ordinamento senza HTML (di solito il primo campo). */
  sort_field: string;
  tags: string[];
  card_ids: number[];
  /** Mazzo della prima carta della nota. */
  deck_name: string | null;
  /** Ultima modifica, secondi epoch. */
  modified: number;
}

export interface NoteSearchResult {
  total: number;
  offset: number;
  notes: NoteSearchItem[];
}

export interface CardCounts {
  new: number;
  learning: number;
  /** In ripasso con intervallo < 21 giorni. */
  young: number;
  /** In ripasso con intervallo ≥ 21 giorni. */
  mature: number;
  suspended: number;
  buried: number;
  total: number;
}

export interface Stats {
  cards: CardCounts;
  /** Un elemento per giorno, dal più vecchio a oggi (`day` 0 = oggi, -1 = ieri…). */
  reviews: { day: number; reviews: number; again: number; seconds: number }[];
  /** Quota di ripassi con risposta diversa da "Di nuovo" nel periodo; null se non ce ne sono. */
  retention: number | null;
  /** Carte da ripassare nei prossimi 7 giorni (`day` 0 = oggi, scadute comprese). */
  forecast: { day: number; due: number }[];
  generated_at: number;
}

export interface DeckPreset {
  id: number;
  name: string;
  /** Quanti mazzi lo usano: con più di uno, cambiarlo cambia anche gli altri. */
  use_count: number;
  new_per_day: number;
  reviews_per_day: number;
  learn_steps_min: number[];
  relearn_steps_min: number[];
  max_answer_seconds: number;
  bury_new_siblings: boolean;
  bury_review_siblings: boolean;
  desired_retention: number;
}

/** Limiti propri del mazzo («Questo mazzo» e «Solo oggi» di Anki); null = quello del preset. */
export interface DeckLimits {
  new: number | null;
  review: number | null;
  new_today: number | null;
  review_today: number | null;
}

export interface DeckOptions {
  deck_id: number;
  deck_name: string;
  filtered: boolean;
  preset_id: number | null;
  preset_name: string | null;
  presets: DeckPreset[];
  new_per_day: number | null;
  reviews_per_day: number | null;
  deck_limits: DeckLimits;
  learn_steps_min: number[];
  relearn_steps_min: number[];
  max_answer_seconds: number | null;
  bury_new_siblings: boolean;
  bury_review_siblings: boolean;
  /** Opzioni della collezione: valgono per tutti i mazzi. */
  new_cards_ignore_review_limit: boolean;
  apply_all_parent_limits: boolean;
  fsrs: boolean;
  desired_retention: number | null;
}

/** PUT /api/decks/{id}/options (specchio di `DeckOptionsIn`). */
export interface DeckOptionsInput {
  preset_id: number;
  new_per_day: number;
  reviews_per_day: number;
  deck_limits: Partial<DeckLimits>;
  learn_steps_min: number[];
  relearn_steps_min: number[];
  max_answer_seconds: number;
  bury_new_siblings: boolean;
  bury_review_siblings: boolean;
  new_cards_ignore_review_limit: boolean;
  apply_all_parent_limits: boolean;
  desired_retention: number | null;
}

/** Utente della sessione (GET /api/auth/me, specchio di `AuthUser`). */
export interface AuthUser {
  name: string;
  username: string | null;
  /** Sessione di un dispositivo collegato con un codice (Smart TV): non gestisce accessi né token. */
  device: boolean;
}

export interface AuthLogout {
  /** End-session di Authentik: ci si naviga per chiudere anche quella sessione. null per una TV collegata con un codice. */
  logout_url: string | null;
}

/* ---- collegamento di una Smart TV con un codice (specchio di schemas.py, backend/app/devices.py) ---- */

/** Per la TV. `secret` resta in memoria e serve solo a `/poll`: mai a schermo né nel QR. */
export interface PairingCreated {
  secret: string;
  /** 8 caratteri, mostrati come XXXX-XXXX e messi nel QR. */
  code: string;
  expires_in: number;
  /** Secondi tra un controllo e l'altro. */
  interval: number;
}

export interface PairingPoll {
  /** `approved`: la risposta ha impostato il cookie di sessione; `expired`: serve un codice nuovo. */
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  user: AuthUser | null;
}

/** Cosa vede il telefono prima di approvare. */
export interface PairingInfo {
  request_id: string;
  /** Etichetta dallo User-Agent, es. «TV LG (webOS)». */
  device: string;
  user_agent: string;
  ip: string;
  created_at: number;
  expires_in: number;
}

/** Dispositivo collegato con un codice (Impostazioni → Dispositivi). */
export interface LinkedDevice {
  id: string;
  device: string;
  user_agent: string;
  ip: string;
  last_ip: string | null;
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
}

/* ---- hub: creazione da agenti, libreria, token, diario delle operazioni (specchio di schemas.py, docs/PIANO-HUB.md) ---- */

export interface HubNoteResult {
  index: number;
  /** `unchanged`: external_id già presente con gli stessi campi; `duplicate`: stesso primo campo senza external_id. */
  status: 'created' | 'updated' | 'unchanged' | 'duplicate' | 'error';
  note_id: number | null;
  card_ids: number[];
  error: string | null;
}

/** Esito di `POST /hub/notes/batch` (la PWA non lo chiama: lo usano gli agenti, qui per specchio). */
export interface HubBatchOut {
  dry_run: boolean;
  created: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  errors: number;
  results: HubNoteResult[];
  /** Id dell'operazione annullabile nel diario; `null` se non è stato scritto niente (dry run, tutte in errore). */
  operation_id: string | null;
}

export type OperationKind = 'add_notes' | 'update_note' | 'create_deck';
/** `applied` = da annullare; `partial` = annullata in parte (si può riprovare); `undone` = annullata del tutto. */
export type OperationStatus = 'applied' | 'partial' | 'undone';

/** Una riga del diario delle operazioni degli agenti (`GET /hub/operations`). */
export interface OperationOut {
  id: string;
  /** Secondi epoch. */
  created_at: number;
  /** Nome dell'agente (slug del token). */
  agent: string;
  kind: OperationKind;
  /** Riepilogo già scritto dal backend, es. «3 note aggiunte in Lingue::Spagnolo». */
  summary: string;
  note_count: number;
  status: OperationStatus;
  /** Secondi epoch dell'ultimo annullamento, `null` se mai annullata. */
  undone_at: number | null;
}

export interface OperationList {
  operations: OperationOut[];
}

export interface UndoSkipped {
  note_id: number | null;
  /** Motivo in italiano (nota modificata o studiata dopo l'operazione, già cancellata…). */
  reason: string;
}

/** Esito di `POST /hub/operations/{id}/undo`. */
export interface UndoOut {
  operation_id: string;
  status: 'undone' | 'partial';
  /** Note tornate com'erano prima di una modifica. */
  restored: number;
  /** Note create dall'operazione e ora cancellate. */
  deleted: number;
  skipped: UndoSkipped[];
}

export interface NoteTagsResult {
  updated: number;
}

/** Una carta fuori dallo studio (libreria): vale anche per le carte sospese. */
export interface CardPreview {
  card_id: number;
  note_id: number;
  deck_id: number;
  deck_name: string;
  question_html: string;
  answer_html: string;
  css: string;
  card_class: string;
  question_av: AvItem[];
  answer_av: AvItem[];
  flag: number;
  suspended: boolean;
}

/** `remote`: solo il telecomando, come schermo (l'app desktop attraverso il ponte); niente REST né /mcp. */
export type TokenScope = 'read' | 'write' | 'remote';

export interface ApiToken {
  id: string;
  name: string;
  scope: TokenScope;
  /** Secondi epoch. */
  created_at: number;
  last_used_at: number | null;
}

/** Risposta alla creazione: `token` si vede UNA volta sola. */
export interface ApiTokenCreated extends ApiToken {
  token: string;
}

/* ---- app collegate con OAuth al server MCP (specchio di schemas.py, backend/app/oauth.py) ---- */

/** Cosa si vede prima di approvare un collegamento (#/authorize). */
export interface OAuthRequestInfo {
  /** Lo dichiara il client alla registrazione: un'indicazione, non una garanzia. */
  client_name: string | null;
  /** Dove torna il browser dopo la decisione: è l'host che conta. */
  redirect_uri: string;
  redirect_host: string;
  /** Tag delle note che creerà: `agent::<agent>`. */
  agent: string;
  expires_in: number;
}

/** L'URL del client (con `code` o `error`) a cui mandare il browser. */
export interface OAuthDecision {
  redirect_to: string;
}

/** Un'app collegata (Impostazioni → Agenti). */
export interface OAuthGrant {
  id: string;
  client_name: string | null;
  agent: string;
  username: string | null;
  /** Secondi epoch. */
  created_at: number;
  last_used_at: number | null;
}

/** Un file da caricare nella cartella media (max 10 MB decodificati; immagini, audio, mp4/webm). */
export interface MediaUpload {
  /** Nome desiderato: il backend lo sanifica e Anki può cambiarlo se esiste già un file diverso. */
  filename: string;
  /** Solo il base64, senza il prefisso `data:…;base64,`. */
  data_base64: string;
}

export interface MediaUploadResult {
  /** Nome da usare nei campi: `<img src="…">` o `[sound:…]`. */
  filename: string;
}

/* ---- ponte del telecomando (solo app desktop, backend/app/remote_bridge.py) ---- */

/** Stato del ponte. Il token non torna mai indietro: solo `token_set`. */
export interface RemoteBridgeStatus {
  server_url: string | null;
  token_set: boolean;
  enabled: boolean;
  /** `retrying`: caduto o rifiutato, riprova da solo (vedi `last_error` e `retry_at`). */
  status: 'off' | 'connecting' | 'connected' | 'retrying';
  last_error: string | null;
  /** Secondi epoch. */
  connected_at: number | null;
  retry_at: number | null;
  /** Telefoni collegati al server come telecomando. */
  remotes: number;
}

export interface RemoteBridgeInput {
  server_url: string;
  /** null/assente = tieni quello salvato. */
  token?: string | null;
  enabled: boolean;
}
