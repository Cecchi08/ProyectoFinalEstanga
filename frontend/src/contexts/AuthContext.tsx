import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { api } from "../services/api";
import { setSessionScope, subscribeDomains } from "../services/syncEngine";
import type { Access, Me, Permission, Role, Session, User } from "../types/api";
import { can as allows, resolveActiveRole } from "../types/api";

interface Auth {
  user: User | null;
  roles: Role[];
  activeRole: Role;
  setActiveRole(role: Role): void;
  permissions: Permission[];
  loading: boolean;
  error: string;
  // GET /auth/me: login y refresh devuelven perfiles pero no permisos,
  // por lo que las pantallas esperan esta carga antes de decidir qué mostrar.
  accessLoading: boolean;
  accessError: string;
  can(...codes: Permission[]): boolean;
  reloadAccess(): Promise<void>;
  /**
   * Reemplaza los perfiles y permisos conocidos con la respuesta directa de una escritura
   * (`POST /me/profiles`), permitiendo activar opcionalmente el nuevo rol de manera atómica
   * sin depender de closures del render anterior.
   */
  applyAccess: (access: Access, nextActiveRole?: Role) => void;
  login(email: string, password: string): Promise<void>;
  accept(session: Session): Promise<void>;
  logout(): Promise<void>;
}

const Context = createContext<Auth | null>(null);

/**
 * Proveedor global de autenticación, perfiles y permisos vigentes en Venti.
 * Sincroniza automáticamente cambios remotos de roles o asignaciones contextuales (`concert_staff`)
 * mediante suscripción a los dominios `me` y `staff` y ante respuestas `403`.
 */
export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [access, setAccess] = useState<Access | null>(null);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [preferredRole, setPreferredRole] = useState<Role | null>(null);
  const sequence = useRef(0);
  const userId = session?.user.id ?? null;

  const roles = useMemo(
    () => (session?.user ? (access?.roles ?? session.roles ?? []) : []),
    [session, access?.roles],
  );
  // Referencia síncrona de roles para evitar closures obsoletos cuando `applyAccess` y `setActiveRole`
  // se invocan dentro del mismo ciclo de ejecución.
  const rolesRef = useRef<Role[]>(roles);
  rolesRef.current = roles;

  const permissions = useMemo(
    () => (session?.user ? (access?.permissions ?? []) : []),
    [session, access?.permissions],
  );
  const activeRole: Role = useMemo(
    () => resolveActiveRole(roles, preferredRole),
    [roles, preferredRole],
  );

  // silent: refresca permisos en segundo plano sin desmontar pantallas protegidas; si falla conserva los actuales.
  const loadAccess = useCallback(async (silent = false) => {
    const request = silent ? sequence.current : ++sequence.current;
    if (!userId) {
      setAccess(null);
      setAccessLoading(false);
      setAccessError("");
      return;
    }
    if (!silent) {
      setAccessLoading(true);
      setAccessError("");
    }
    try {
      const { data } = await api.request<Me>("/auth/me");
      if (request === sequence.current) {
        const nextAccess = { roles: data.roles, permissions: data.permissions ?? [] };
        rolesRef.current = nextAccess.roles;
        setAccess(nextAccess);
        setSession((prev) =>
          prev && prev.user.id === data.user.id
            ? { ...prev, user: { ...prev.user, ...data.user }, roles: data.roles }
            : prev,
        );
      }
    } catch (e) {
      if (request === sequence.current && !silent) {
        setAccess(null);
        setAccessError(
          e instanceof Error
            ? e.message
            : "No se pudieron cargar tus permisos.",
        );
      }
    } finally {
      if (request === sequence.current && !silent) setAccessLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    api.onSession = (nextSession) => {
      setSessionScope(nextSession?.user.id ?? null);
      if (!nextSession) {
        // Invalida permisos, roles y consultas /auth/me en vuelo en el mismo commit de cierre de sesión.
        sequence.current++;
        rolesRef.current = [];
        setAccess(null);
        setPreferredRole(null);
        setAccessError("");
        setAccessLoading(false);
        setError("");
      }
      setSession(nextSession);
    };
    api
      .restore()
      .catch((e: unknown) =>
        setError(
          e instanceof Error ? e.message : "No se pudo restaurar la sesión.",
        ),
      )
      .finally(() => setLoading(false));
    return () => {
      api.onSession = () => { };
    };
  }, []);

  useEffect(() => {
    setPreferredRole(null);
    void loadAccess();
    return () => {
      sequence.current++;
    };
  }, [loadAccess]);

  // Sincroniza roles, permisos y asignaciones contextuales de staff desde el motor central (y ante 403).
  const lastReload = useRef(0);
  useEffect(() => {
    if (!userId) return;
    const refresh = (force = false) => {
      if (!force && Date.now() - lastReload.current < 1500) return;
      lastReload.current = Date.now();
      void loadAccess(true);
    };
    api.onForbidden = () => refresh(false);
    const unsubMe = subscribeDomains(["me", "staff"], () => refresh(true));
    return () => {
      api.onForbidden = () => { };
      unsubMe();
    };
  }, [userId, loadAccess]);

  const setActiveRole = useCallback((nextRole: Role) => {
    if (rolesRef.current.includes(nextRole)) {
      setPreferredRole(nextRole);
    }
  }, []);

  const can = useCallback(
    (...codes: Permission[]) => allows(permissions, codes),
    [permissions],
  );

  const reloadAccess = useCallback(() => loadAccess(), [loadAccess]);

  const applyAccess = useCallback((next: Access, nextActiveRole?: Role) => {
    sequence.current++;
    rolesRef.current = next.roles;
    setAccess({ roles: next.roles, permissions: next.permissions ?? [] });
    if (nextActiveRole && next.roles.includes(nextActiveRole)) {
      setPreferredRole(nextActiveRole);
    }
    setAccessError("");
    setAccessLoading(false);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const result = await api.request<Session>("/auth/login", {
      method: "POST",
      body: { email, password },
      auth: false,
    });
    await api.accept(result.data);
    setError("");
  }, []);

  const accept = useCallback((nextSession: Session) => api.accept(nextSession), []);
  const logout = useCallback(async () => {
    await api.logout();
  }, []);

  const value = useMemo<Auth>(
    () => ({
      user: session?.user ?? null,
      roles,
      activeRole,
      setActiveRole,
      permissions,
      loading,
      error,
      accessLoading,
      accessError,
      can,
      reloadAccess,
      applyAccess,
      login,
      accept,
      logout,
    }),
    [
      session?.user,
      roles,
      activeRole,
      setActiveRole,
      permissions,
      loading,
      error,
      accessLoading,
      accessError,
      can,
      reloadAccess,
      applyAccess,
      login,
      accept,
      logout,
    ],
  );

  return (
    <Context.Provider value={value}>
      {children}
    </Context.Provider>
  );
}

/** Devuelve el contexto de autenticación actual; lanza error si se usa fuera de AuthProvider. */
export function useAuth() {
  const value = useContext(Context);
  if (!value) throw new Error("AuthProvider requerido");
  return value;
}
