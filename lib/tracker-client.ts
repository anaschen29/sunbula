export type Role = 'admin' | 'section' | 'display';
export type TrackerEvent = {
  id: string;
  title: string;
  startingCents: number;
  goalCents: number;
  mode: 'live' | 'practice';
  status: 'live' | 'closed';
  createdAt: string;
  onlinePledgesEnabled?: boolean;
};
export type Entry = {
  id: string;
  sectionId: string;
  sectionLabel: string;
  unitAmountCents: number;
  quantity: number;
  totalCents: number;
  createdAt: string;
  voidedAt: string | null;
  leaderName?: string | null;
  sectionKind?: 'room' | 'audience';
  donorName?: string | null;
  donorEmail?: string | null;
  donorPhone?: string | null;
};
export type Section = {
  id: string;
  label: string;
  token: string | null;
  kind?: 'room' | 'audience';
  totalCents: number;
  pledgeCount: number;
  leaders?: {name: string}[];
};
export type Snapshot = {
  role: Role;
  event: TrackerEvent;
  totals: {newCents: number; totalCents: number; pledgeCount: number};
  section?: {id: string; label: string};
  entries: Entry[];
  sections?: Section[];
  adminToken?: string;
  displayToken?: string;
};
export type Route = {eventId: string; view: Role | 'audience'; token: string; sectionId: string};
export type Pending = {
  id: string;
  unitAmountCents: number;
  quantity: number;
  leaderId?: string;
  createdAt: string;
  error?: string;
};

export function money(cents: number, decimals = false) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: decimals || cents % 100 ? 2 : 0
  }).format(cents / 100);
}

export function dollars(text: string): number | null {
  const value = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

export const time = (value: string) =>
  new Date(value).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

const organizerStorage = 'sunbula:organizer-key';
export function clearSessionStorage(eventId: string) {
  const scopes = {
    localStorage: ['sunbula:lead:', 'sunbula:outbox:', 'mcsf:pending:'],
    sessionStorage: ['mcsf:access:', 'mcsf:audience:'],
  } as const;
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[store];
      for (const key of Object.keys(storage)) {
        if (key.split(':', 3)[2] === eventId && scopes[store].some(prefix => key.startsWith(prefix))) {
          storage.removeItem(key);
        }
      }
    } catch { /* Some browsers disable device storage. */ }
  }
}

export function saveOrganizerKey(key: string) {
  sessionStorage.setItem(organizerStorage, key);
}
export function requestHeaders(token = '', initial?: HeadersInit) {
  const headers = new Headers(initial);
  if (token) {
    headers.set('Authorization', 'Bearer ' + token);
  } else if (!headers.has('X-Organizer-Key')) {
    try {
      const stored = sessionStorage.getItem(organizerStorage);
      if (stored) headers.set('X-Organizer-Key', stored);
    } catch { /* The hosted site can authenticate the organizer without storage. */ }
  }
  return headers;
}

export async function api<T>(path: string, token: string | null = '', init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    // A null token is an explicitly public request, even on an organizer's browser.
    const headers = token === null ? new Headers(init.headers) : requestHeaders(token, init.headers);
    if (init.body) headers.set('Content-Type', 'application/json');
    const response = await fetch(path, {
      ...init, credentials: token === null ? 'omit' : init.credentials,
      cache: 'no-store', signal: controller.signal, headers
    });
    const result = await response.json().catch(() => ({})) as {error?: string; code?: string};
    if (!response.ok) {
      throw new ApiError(result.error || 'The tracker could not complete this request.', response.status, result.code);
    }
    return result as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('Could not reach the tracker. Check your connection.', 0);
  } finally {
    clearTimeout(timeout);
  }
}

export function readRoute(): Route | null {
  const params = new URLSearchParams(window.location.search);
  const eventId = params.get('event');
  const requested = params.get('view');
  if (requested === 'display' || requested === 'audience') {
    // Older projector links carried a token in the fragment. The session URL now suffices.
    if (new URLSearchParams(window.location.hash.slice(1)).has('key')) {
      try { window.history.replaceState(null, '', window.location.pathname + window.location.search); }
      catch { /* The old link still works if the browser restricts history changes. */ }
    }
    return {eventId: eventId || '', view: requested, token: '', sectionId: ''};
  }
  if (!eventId) return null;
  const view: Role = requested === 'section' ? 'section' : 'admin';
  const sectionId = params.get('section') || '';
  const storageKey = ['mcsf:access', eventId, view, sectionId].join(':');
  let token = new URLSearchParams(window.location.hash.slice(1)).get('key') || '';
  if (token) {
    try {
      sessionStorage.setItem(storageKey, token);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch { /* Retain the private link on storage-restricted devices. */ }
  } else {
    try { token = sessionStorage.getItem(storageKey) || ''; } catch { /* Owner access can use host identity. */ }
  }
  return {eventId, view, token, sectionId};
}

export function shareLink(eventId: string, view: Route['view'], token = '', sectionId = '') {
  const url = new URL('/', window.location.origin);
  url.searchParams.set('event', eventId);
  url.searchParams.set('view', view);
  if (sectionId) url.searchParams.set('section', sectionId);
  if (view === 'admin' || view === 'section') url.hash = new URLSearchParams({key: token}).toString();
  return url.toString();
}
