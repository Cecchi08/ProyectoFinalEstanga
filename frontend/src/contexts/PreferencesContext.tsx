import { createContext, useCallback, useContext, useMemo, type PropsWithChildren } from "react";
import { useResource } from "../hooks/useResource";
import { api } from "../services/api";
import { useAction } from "../components/ui";

interface Preferences {
  recommendations_enabled: boolean;
  notifications_enabled: boolean;
}
interface PreferencesState {
  enabled: boolean | null;
  notificationsEnabled: boolean | null;
  loading: boolean;
  saving: boolean;
  error: string;
  reload(): Promise<void>;
  setEnabled(enabled: boolean): Promise<void>;
  setNotificationsEnabled(enabled: boolean): Promise<void>;
}
const Context = createContext<PreferencesState | null>(null);

/**
 * Proveedor de preferencias de usuario (recomendaciones y notificaciones).
 * Memoriza callbacks y valor del contexto para evitar rerenders innecesarios en suscriptores.
 */
export function PreferencesProvider({ children }: PropsWithChildren) {
  const resource = useResource<Preferences>("/preferences");
  const action = useAction();
  const runAction = action.run;
  const reload = resource.reload;

  const setNotificationsEnabled = useCallback(
    (enabled: boolean) =>
      runAction(async () => {
        await api.request<Preferences>("/preferences/update", {
          method: "POST",
          body: { notifications_enabled: enabled },
        });
      }),
    [runAction],
  );

  const setEnabled = useCallback(
    (enabled: boolean) =>
      runAction(async () => {
        await api.request<Preferences>("/preferences/update", {
          method: "POST",
          body: { recommendations_enabled: enabled },
        });
      }),
    [runAction],
  );

  const enabled = resource.result?.data.recommendations_enabled ?? null;
  const notificationsEnabled = resource.result?.data.notifications_enabled ?? null;
  const errorMessage = resource.error || action.error;

  const value = useMemo<PreferencesState>(
    () => ({
      enabled,
      notificationsEnabled,
      loading: resource.loading,
      saving: action.busy,
      error: errorMessage,
      reload,
      setNotificationsEnabled,
      setEnabled,
    }),
    [
      enabled,
      notificationsEnabled,
      resource.loading,
      action.busy,
      errorMessage,
      reload,
      setNotificationsEnabled,
      setEnabled,
    ],
  );

  return (
    <Context.Provider value={value}>
      {children}
    </Context.Provider>
  );
}

/** Devuelve las preferencias de notificaciones/recomendaciones del usuario autenticado. */
export function usePreferences() {
  const value = useContext(Context);
  if (!value) throw new Error("PreferencesProvider requerido");
  return value;
}
