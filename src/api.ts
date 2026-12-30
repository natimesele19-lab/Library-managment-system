import i18n from "./i18n";

export type ApiRecord = Record<string, unknown> & { id: string };

const configuredApiUrl = (import.meta.env.VITE_API_URL?.trim() || "").replace(/\/+$/, "");
const API_BASE = /\/api$/i.test(configuredApiUrl) ? configuredApiUrl : `${configuredApiUrl}/api`;
const CACHE_PREFIX = "library-cache-v1:";
const QUEUE_KEY = "library-offline-queue-v1";
const ACTIVE_TENANT_KEY = "library-active-tenant";
const COLLECTION_PATHS = new Set([
  "/books",
  "/exam-sheets",
  "/patrons",
  "/loans",
  "/inventory",
  "/media",
  "/reservations",
  "/custom-fields",
  "/portal/loans",
  "/portal/reservations",
  "/audit-logs",
  "/notifications",
]);

type QueuedAction = { id: string; userId: string; path: string; data: unknown };

const EMPTY_DASHBOARD = {
  totalBooks: 0,
  totalExamSheets: 0,
  availableBooks: 0,
  borrowedBooks: 0,
  activeStudents: 0,
  borrowersThisMonth: 0,
  overdueBooks: 0,
  finesCollected: 0,
  borrowingTrends: [],
  categories: [],
  bookCategories: [],
  recentLoans: [],
};

function currentUserId(): string {
  try {
    const user = JSON.parse(localStorage.getItem("library-user") || "null") as { id?: unknown } | null;
    const userId = typeof user?.id === "string" ? user.id : "anonymous";
    return `${userId}:${localStorage.getItem(ACTIVE_TENANT_KEY) || "public-default"}`;
  } catch {
    return `anonymous:${localStorage.getItem(ACTIVE_TENANT_KEY) || "public-default"}`;
  }
}

export function setApiTenantId(tenantId: string | null): void {
  if (tenantId) localStorage.setItem(ACTIVE_TENANT_KEY, tenantId);
  else localStorage.removeItem(ACTIVE_TENANT_KEY);
}

function cachePrefix(): string {
  return `${CACHE_PREFIX}${encodeURIComponent(currentUserId())}:`;
}

function readCache<T>(path: string): T | undefined {
  try {
    const cached = localStorage.getItem(`${cachePrefix()}${encodeURIComponent(path)}`);
    return cached === null ? undefined : JSON.parse(cached) as T;
  } catch {
    return undefined;
  }
}

function writeCache(path: string, value: unknown): void {
  try {
    localStorage.setItem(`${cachePrefix()}${encodeURIComponent(path)}`, JSON.stringify(value));
  } catch {
    // Keep the network response usable when browser storage is unavailable or full.
  }
}

function readQueue(): QueuedAction[] {
  try {
    const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]") as unknown;
    return Array.isArray(queue) ? queue as QueuedAction[] : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedAction[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    throw new Error(i18n.t("offlineQueueStorageFull"));
  }
}

function getCachedResource(pathname: string): Record<string, unknown>[] {
  const prefix = cachePrefix();
  const found: Record<string, unknown>[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix)) continue;
    try {
      const cachedPath = decodeURIComponent(key.slice(prefix.length));
      if (new URL(cachedPath, window.location.origin).pathname !== pathname) continue;
      const value = JSON.parse(localStorage.getItem(key) || "null") as unknown;
      if (Array.isArray(value)) found.push(...value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object")));
    } catch {
      continue;
    }
  }
  return [...new Map(found.map((record) => [String(record.id), record])).values()];
}

function filterCached(path: string): unknown | undefined {
  const exact = readCache<unknown>(path);
  if (exact !== undefined) return exact;
  let requested: URL;
  try {
    requested = new URL(path, window.location.origin);
  } catch {
    return undefined;
  }
  const records = getCachedResource(requested.pathname);
  if (!records.length) return undefined;
  const params = requested.searchParams;
  const search = params.get("search")?.trim().toLowerCase();
  const filtered = records.filter((record) => {
    if (search && !Object.values(record).some((value) => String(value ?? "").toLowerCase().includes(search))) return false;
    const type = params.get("type");
    const recordType = record.type ?? record.borrowerType;
    if (type && type !== "ALL" && recordType && String(recordType) !== type) return false;
    const status = params.get("status");
    if (status && status !== "ALL" && record.status && String(record.status) !== status && !(status === "ACTIVE" && record.status === "CHECKED_OUT")) return false;
    const patronId = params.get("patronId");
    if (patronId && String(record.patronId ?? "") !== patronId) return false;
    return true;
  });
  return filtered;
}

function emptyResponse(path: string): unknown | undefined {
  let pathname: string;
  try {
    pathname = new URL(path, window.location.origin).pathname;
  } catch {
    return undefined;
  }
  if (pathname === "/dashboard") return EMPTY_DASHBOARD;
  if (COLLECTION_PATHS.has(pathname)) return [];
  return undefined;
}

function isQueueable(path: string): boolean {
  return path === "/patrons" || path === "/loans";
}

function queueAction(path: string, data: unknown): Record<string, unknown> {
  if (containsCredential(data)) throw new Error(i18n.t("offlineCredentialAction"));
  const id = `offline-${crypto.randomUUID()}`;
  const action = { id, userId: currentUserId(), path, data };
  writeQueue([...readQueue(), action]);
  if (path === "/patrons") return { ...(data as Record<string, unknown>), id, active: true, offlinePending: true };
  return { id, offlinePending: true };
}

function containsCredential(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsCredential);
  return Object.entries(value).some(([key, child]) =>
    /password|passcode|pin|otp|verification.?code|token|secret/i.test(key) || containsCredential(child));
}

function pendingRecords(path: string, records: Record<string, unknown>[]): Record<string, unknown>[] {
  const params = new URL(path, window.location.origin).searchParams;
  const pending = readQueue().filter((action) => action.userId === currentUserId());
  const additions: Record<string, unknown>[] = [];
  for (const action of pending) {
    const data = action.data as Record<string, unknown>;
    if (action.path === "/patrons" && path.split("?", 1)[0] === "/patrons") {
      if (!params.get("type") || params.get("type") === data.type) additions.push({ ...data, id: action.id, active: true, offlinePending: true });
    }
    if (action.path === "/loans" && path.split("?", 1)[0] === "/loans") {
      if (params.get("type") && params.get("type") !== "ALL" && params.get("type") !== data.patronType) continue;
      const patron = getCachedResource("/patrons").find((record) => record.id === data.patronId);
      const items = Array.isArray(data.items) ? data.items as { type: string; id: string }[] : [];
      for (const [index, item] of items.entries()) {
        const resourcePath = item.type === "BOOK" ? "/books" : "/exam-sheets";
        const resource = getCachedResource(resourcePath).find((record) => record.id === item.id);
        additions.push({
          id: `${action.id}-${index}`, loanItemId: `${action.id}-${index}`, loanId: action.id,
          itemType: item.type, title: resource?.title ?? "Offline queued item", author: resource?.author ?? resource?.subject ?? "",
          borrowerName: patron?.name ?? "", memberCode: patron?.memberCode ?? "", patronId: data.patronId,
          borrowerType: data.patronType, borrowDate: data.borrowDate, dueDate: data.dueDate, status: "CHECKED_OUT", fine: 0, finePaid: 0, fineRemaining: 0,
          offlinePending: true,
        });
      }
    }
  }
  return [...records, ...additions.filter((item) => !records.some((record) => record.id === item.id))];
}

async function syncOfflineQueue(): Promise<void> {
  if (!navigator.onLine || syncingQueue) return;
  syncingQueue = true;
  try {
    const queue = readQueue();
    const actions = [...queue];
    const remaining: QueuedAction[] = [];
    for (const [index, action] of actions.entries()) {
      if (action.userId !== currentUserId()) {
        remaining.push(action);
        continue;
      }
      try {
        const result = await request<unknown>(action.path, { method: "POST", body: JSON.stringify(action.data) }, false);
        if (action.path === "/patrons" && result && typeof result === "object" && typeof (result as { id?: unknown }).id === "string") {
          const realPatronId = (result as { id: string }).id;
          for (const later of actions.slice(index + 1)) {
            if (later.path !== "/loans" || !later.data || typeof later.data !== "object") continue;
            const loanData = later.data as Record<string, unknown>;
            if (loanData.patronId === action.id) later.data = { ...loanData, patronId: realPatronId };
          }
        }
      } catch {
        remaining.push(...actions.slice(index));
        break;
      }
    }
    writeQueue(remaining);
    if (remaining.length < queue.length) window.dispatchEvent(new Event("library:offline-sync-complete"));
  } finally {
    syncingQueue = false;
  }
}

let syncingQueue = false;
const inFlightGetRequests = new Map<string, Promise<unknown>>();
if (typeof window !== "undefined") {
  window.addEventListener("online", () => { void syncOfflineQueue(); });
  if (navigator.onLine) void syncOfflineQueue();
}

async function fetchApi(path: string, options: RequestInit): Promise<Response> {
  const url = `${API_BASE}${path}`;
  try {
    const headers = new Headers(options.headers);
    const tenantId = localStorage.getItem(ACTIVE_TENANT_KEY);
    if (tenantId) headers.set("X-Tenant-Id", tenantId);
    return await fetch(url, { ...options, headers, credentials: "include" });
  } catch {
    throw new Error(i18n.t("apiOffline"));
  }
}

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function isUnauthorizedError(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && cause.status === 401;
}

function safeApiError(status: number, body: unknown): Error {
  const errorCode = body && typeof body === "object" && "errorCode" in body
    ? (body as { errorCode?: unknown }).errorCode
    : undefined;
  const messages: Record<string, string> = {
    LOAN_LIMIT_REACHED: "loanLimitReached",
    LOAN_TERM_EXCEEDED: "loanTermExceeded",
  };
  const translation = typeof errorCode === "string" ? messages[errorCode] : undefined;
  if (import.meta.env.DEV) console.warn(`[API] Request failed with status ${status}.`);
  return new ApiError(status, translation ? i18n.t(translation) : i18n.t("apiRequestFailed"));
}

export function safeErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error) {
    const message = cause.message.trim();
    if (message && !/(https?:\/\/|\/api\/|onrender\.com|cloudflare|cors|prisma|P\d{4}|database|sql|stack trace|ECONN|ERR_|at\s+\S+\s+\()/i.test(message)) {
      return message;
    }
  }
  return fallback;
}

function invalidateCache(paths: string[]): void {
  for (const path of paths) {
    try {
      localStorage.removeItem(`${cachePrefix()}${encodeURIComponent(path)}`);
    } catch {
      // Cache invalidation must not turn a successful server write into a failed save.
    }
  }
}

export async function request<T>(path: string, options: RequestInit = {}, allowQueue = true): Promise<T> {
  const method = options.method || "GET";
  if (method === "GET" && !navigator.onLine) {
    const cached = filterCached(path);
    if (cached !== undefined) return pendingRecords(path, Array.isArray(cached) ? cached as Record<string, unknown>[] : []) as T;
    const fallback = emptyResponse(path);
    if (fallback !== undefined) return fallback as T;
    throw new Error(i18n.t("apiOffline"));
  }
  if (allowQueue && method === "POST" && isQueueable(path) && !navigator.onLine) {
    return queueAction(path, JSON.parse(String(options.body || "{}"))) as T;
  }
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && options.body) headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetchApi(path, { ...options, headers, credentials: "include" });
  } catch (cause) {
    if (method === "GET") {
      const cached = filterCached(path);
      if (cached !== undefined) return pendingRecords(path, Array.isArray(cached) ? cached as Record<string, unknown>[] : []) as T;
      const fallback = emptyResponse(path);
      if (fallback !== undefined) return fallback as T;
    }
    if (allowQueue && method === "POST" && isQueueable(path)) return queueAction(path, JSON.parse(String(options.body || "{}"))) as T;
    throw cause;
  }
  if (response.status === 401 && path !== "/auth/me" && path !== "/auth/login") {
    localStorage.removeItem("library-token");
    window.dispatchEvent(new Event("library:unauthorized"));
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (method === "GET" && response.status >= 500) {
      const cached = filterCached(path);
      if (cached !== undefined) return pendingRecords(path, Array.isArray(cached) ? cached as Record<string, unknown>[] : []) as T;
      const fallback = emptyResponse(path);
      if (fallback !== undefined) return fallback as T;
    }
    throw safeApiError(response.status, body);
  }
  if (method === "GET") {
    writeCache(path, body);
    if (Array.isArray(body)) return pendingRecords(path, body as Record<string, unknown>[]) as T;
  }
  if (method !== "GET") {
    invalidateCache([path, "/public/settings", "/admin/settings", "/admin/operations-settings"]);
  }
  return body as T;
}

function deduplicatedGet<T>(path: string): Promise<T> {
  const key = `${cachePrefix()}${encodeURIComponent(path)}`;
  const current = inFlightGetRequests.get(key);
  if (current) return current as Promise<T>;
  const pending = request<T>(path);
  inFlightGetRequests.set(key, pending);
  void pending.then(
    () => { if (inFlightGetRequests.get(key) === pending) inFlightGetRequests.delete(key); },
    () => { if (inFlightGetRequests.get(key) === pending) inFlightGetRequests.delete(key); },
  );
  return pending;
}

const staleWhileRevalidatePaths = new Set([
  "/public/settings",
  "/public/catalog",
  "/public/customization",
]);

function getStale<T>(path: string, onUpdate: (value: T) => void, onError?: (error: unknown) => void): Promise<T> {
  const pathname = path.split("?", 1)[0];
  if (!staleWhileRevalidatePaths.has(pathname)) {
    return Promise.reject(new Error(`Stale reads are not enabled for ${pathname}.`));
  }
  const cached = readCache<T>(path);
  if (cached === undefined) return deduplicatedGet<T>(path);
  void deduplicatedGet<T>(path).then(onUpdate).catch((cause: unknown) => {
    if (onError) onError(cause);
    else console.warn(`Unable to refresh cached public data for ${pathname}.`, cause);
  });
  return Promise.resolve(cached);
}

export async function download(path: string): Promise<Blob> {
  const response = await fetchApi(path, { credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw safeApiError(response.status, body);
  }
  return response.blob();
}

export const api = {
  get: <T>(path: string) => deduplicatedGet<T>(path),
  getStale,
  post: <T>(path: string, data: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(data) }),
  patch: <T>(path: string, data: unknown) => request<T>(path, { method: "PATCH", body: JSON.stringify(data) }),
  put: <T>(path: string, data: unknown) => request<T>(path, { method: "PUT", body: JSON.stringify(data) }),
  delete: <T>(path: string, data?: unknown) => request<T>(path, {
    method: "DELETE",
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  }),
};
