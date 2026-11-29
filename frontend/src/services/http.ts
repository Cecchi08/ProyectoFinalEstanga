import type { Envelope, Session } from "../types/api";

// Diferencia entre el reloj del servidor y el del cliente (serverNowMs - clientNowMs).
// Se captura automáticamente desde la cabecera HTTP Date cuando está disponible; si no, usa 0.
let serverClockOffsetMs = 0;

// Actualiza el desfase horario usando la fecha del servidor.
export function updateClockOffset(serverIsoOrDateHeader: string | null | undefined, clientNowMs = Date.now()): void {
  if (!serverIsoOrDateHeader) return;
  const parsed = Date.parse(serverIsoOrDateHeader);
  if (!Number.isNaN(parsed)) {
    serverClockOffsetMs = parsed - clientNowMs;
  }
}

// Devuelve la hora estimada del servidor para cálculos de vencimiento (reservas/holds).
export function getServerNow(clientNowMs = Date.now()): number {
  return clientNowMs + serverClockOffsetMs;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export interface TokenStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const statusMessage = (status: number) => {
  if (status >= 500) return "VENTI no está disponible en este momento. Intentá nuevamente más tarde.";
  const messages: Record<number, string> = {
    400: "No pudimos procesar la solicitud. Revisá los datos.",
    401: "Iniciá sesión nuevamente.",
    403: "No tenés permiso para realizar esta acción.",
    404: "No encontramos el recurso solicitado.",
    409: "El estado cambió. Actualizá la pantalla antes de continuar.",
    422: "Revisá los campos y sus formatos antes de continuar.",
    429: "Demasiadas solicitudes. Esperá unos minutos antes de reintentar.",
  };
  return messages[status] ?? "No se pudo completar la operación.";
};
export class HttpClient {
  private session: Session | null = null;
  private refreshFlight: Promise<Session> | null = null;
  private logoutFlight: Promise<void> | null = null;
  private revision = 0;
  private writes: Promise<void> = Promise.resolve();
  onSession: (session: Session | null) => void = () => {};
  // Un 403 puede indicar que un perfil fue revocado desde que se leyó /auth/me: la app recarga sus permisos.
  onForbidden: () => void = () => {};
  // Notifica cada respuesta exitosa para mantener sincronizado el store reactivo de estado local.
  onSuccess: (
    path: string,
    options: { method?: string; body?: unknown },
    payload: Envelope<unknown>,
  ) => void = () => {};
  readonly base: string;
  private storage: TokenStorage;
  private transport: typeof fetch;

  constructor(
    base: string,
    storage: TokenStorage,
    transport: typeof fetch = (...args) => fetch(...args),
  ) {
    this.base = base;
    this.storage = storage;
    this.transport = transport;
  }
  private persist(refreshToken: string | null) {
    this.writes = this.writes
      .catch(() => {})
      .then(() =>
        refreshToken
          ? this.storage.set("venti.refresh", refreshToken)
          : Promise.resolve(this.storage.remove("venti.refresh")).catch(() => {}),
      );
    return this.writes;
  }
  hasSession(): boolean {
    return Boolean(this.session?.user?.id);
  }
  async accept(session: Session) {
    const revision = ++this.revision;
    try {
      await this.persist(session.refreshToken);
    } catch (error) {
      if (revision === this.revision) await this.clear().catch(() => {});
      throw error;
    }
    if (revision !== this.revision) return;
    this.session = session;
    this.onSession(session);
  }
  async clear() {
    this.revision++;
    this.session = null;
    this.refreshFlight = null;
    await this.persist(null);
    this.onSession(null);
  }
  async restore() {
    const token = await this.storage.get("venti.refresh");
    if (token) await this.refresh(token);
  }
  private refresh(token?: string): Promise<Session> {
    if (this.refreshFlight) return this.refreshFlight;
    const revision = this.revision;
    const refreshToken = token ?? this.session?.refreshToken;
    const flight = (async () => {
      try {
        if (!refreshToken)
          throw new ApiError(
            "SESSION_EXPIRED",
            "Iniciá sesión nuevamente.",
            401,
          );
        const response = await this.request<Session>("/auth/refresh", {
          method: "POST",
          body: { refreshToken },
          auth: false,
        });
        if (revision !== this.revision)
          throw new ApiError("SESSION_CHANGED", "La sesión cambió.", 401);
        await this.accept(response.data);
        return response.data;
      } catch (error) {
        // Solo limpiamos la sesión almacenada cuando el servidor rechaza explícitamente
        // el refresh token (401/403). Errores de transporte, timeouts o 5xx conservan el token.
        const isExplicitAuthRejection =
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403);
        if (revision === this.revision && isExplicitAuthRejection) {
          await this.clear();
        }
        throw error;
      }
    })();
    this.refreshFlight = flight;
    void flight
      .finally(() => {
        if (this.refreshFlight === flight) this.refreshFlight = null;
      })
      .catch(() => {});
    return flight;
  }
  async logout() {
    if (this.logoutFlight) return this.logoutFlight;
    const flight = (async () => {
      const token = this.session?.refreshToken;
      // Limpia primero el estado y almacenamiento local para garantizar cierre offline e inmediato.
      await this.clear();
      if (!token) return;
      try {
        await this.request("/auth/logout", {
          method: "POST",
          body: { refreshToken: token },
          auth: false,
        });
      } catch {
        // La revocación remota es best-effort; un fallo de red o 5xx no bloquea el cierre local.
      }
    })();
    this.logoutFlight = flight;
    try {
      await flight;
    } finally {
      if (this.logoutFlight === flight) this.logoutFlight = null;
    }
  }
  // Ejecuta una petición HTTP al backend, adjunta Bearer token, sincroniza reloj y reintenta tras refresh si da 401.
  async request<T>(
    path: string,
    options: { method?: string; body?: unknown; auth?: boolean; headers?: Record<string, string> } = {},
    retry = true,
  ): Promise<Envelope<T>> {
    // Omite el token cuando auth === false (endpoints públicos).
    const requestRevision = this.revision;
    const token =
      options.auth === false ? undefined : this.session?.accessToken;
    const userId = this.session?.user.id;
    let response: Response;
    try {
      // Llama al endpoint del backend combinando base + path.
      response = await this.transport(this.base + path, {
        method: options.method ?? "POST",
        headers: {
          Accept: "application/json",
          ...options.headers,
          ...(options.body !== undefined
            ? { "Content-Type": "application/json; charset=utf-8" }
            : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      // Sincroniza el reloj local con la cabecera Date del servidor.
      updateClockOffset(response.headers?.get?.("date"));
    } catch {
      throw new ApiError(
        "NETWORK_ERROR",
        "No pudimos conectar con VENTI. Revisá tu conexión.",
      );
    }
    // Si expiró el access token (401), intenta renovarlo una sola vez y reintenta la petición.
    if (response.status === 401 && token && retry) {
      if (requestRevision !== this.revision || this.session?.user.id !== userId)
        throw new ApiError(
          "SESSION_CHANGED",
          "La sesión cambió. Volvé a intentar.",
          401,
        );
      if (this.session?.accessToken === token) await this.refresh();
      if (!this.session)
        throw new ApiError("SESSION_EXPIRED", "Iniciá sesión nuevamente.", 401);
      return this.request(path, options, false);
    }
    // Respuestas 204 sin cuerpo devuelven sobre vacío exitoso.
    if (response.status === 204) {
      const emptyEnvelope: Envelope<T> = { success: true, data: undefined as T };
      this.onSuccess(path, options, emptyEnvelope as Envelope<unknown>);
      return emptyEnvelope;
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ApiError(
        "INVALID_RESPONSE",
        response.ok ? "Respuesta inesperada del servidor. Intentá nuevamente." : statusMessage(response.status),
        response.status,
      );
    }
    // Ante 403 autenticado, notifica para recargar permisos vigentes desde /auth/me.
    if (response.status === 403 && token) this.onForbidden();
    // Traduce errores de API al modelo tipado ApiError.
    if (!response.ok) {
      const error = record(payload) && record(payload.error) ? payload.error : {};
      throw new ApiError(
        typeof error.code === "string" ? error.code : "API_ERROR",
        response.status >= 500 || error.code === "INTERNAL_ERROR" ||
        (response.status === 422 && error.code === "VALIDATION_ERROR") || typeof error.message !== "string"
          ? statusMessage(response.status)
          : error.message,
        response.status,
      );
    }
    // Verifica la estructura estándar { success: true, data } del backend.
    if (!record(payload) || payload.success !== true || !("data" in payload) || payload.data === null)
      throw new ApiError("INVALID_RESPONSE", "Respuesta inesperada del servidor. Intentá nuevamente.", response.status);
    const envelope = payload as unknown as Envelope<T>;
    this.onSuccess(path, options, envelope as Envelope<unknown>);
    return envelope;
  }
}
// Normaliza la URL base de la API y evita usar por error la URL del propio frontend en Vercel/local,
// preservando siempre puertos explícitos configurados en localhost o 127.0.0.1 (ej. :4000).
export const normalizeApiBase = (
  value: string | undefined,
  fallback = "http://localhost:3000",
  currentHost = typeof window !== "undefined" ? (window.location?.hostname ?? "").toLowerCase() : "",
  currentPort = typeof window !== "undefined" ? (window.location?.port ?? "") : "",
) => {
  const raw = value?.trim();
  if (!raw) return fallback;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const isLocalHost = host === "localhost" || host === "127.0.0.1";
    const isSameHost = Boolean(currentHost && host === currentHost);
    const portMatches = !currentPort || url.port === currentPort;
    const isLikelyFrontend = isSameHost && (isLocalHost ? portMatches : /\.vercel\.app$/i.test(host));
    if (isLikelyFrontend) {
      console.warn(
        "EXPO_PUBLIC_API_URL apunta al frontend. Reemplazá el valor por la URL pública del backend en Vercel.",
      );
      return fallback;
    }
    return url.origin.replace(/\/+$/, "");
  } catch {
    return fallback;
  }
};
export const query = (values: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== "") params.set(key, String(value));
  });
  return params.toString() ? `?${params}` : "";
};
