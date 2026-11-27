import { AppState, Platform } from "react-native";
import { configureSyncEnvironment, syncNow } from "./syncEngine";

let installed = false;

const canPollNow = (): boolean => {
  if (AppState.currentState && AppState.currentState !== "active") return false;
  if (Platform.OS === "web" && typeof document !== "undefined" && document.visibilityState === "hidden") {
    return false;
  }
  if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.onLine === false) {
    return false;
  }
  return true;
};

// Registra una única vez los listeners de primer plano, visibilidad web y conectividad.
export function ensureSyncLifecycle(): void {
  if (installed) return;
  installed = true;

  configureSyncEnvironment(canPollNow);

  AppState.addEventListener("change", (state) => {
    configureSyncEnvironment(canPollNow);
    if (state === "active") void syncNow({ force: true });
  });

  if (Platform.OS === "web" && typeof window !== "undefined") {
    const onActive = () => {
      configureSyncEnvironment(canPollNow);
      void syncNow({ force: true });
    };
    window.addEventListener("focus", onActive);
    window.addEventListener("online", onActive);
    window.addEventListener("offline", () => {
      configureSyncEnvironment(canPollNow);
    });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        configureSyncEnvironment(canPollNow);
        if (document.visibilityState === "visible") void syncNow({ force: true });
      });
    }
  }
}
