import { useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Appearance, Easing, Platform } from "react-native";
import { storage } from "../../services/storage";
import { palettes, type ColorToken, type ThemeName } from "./palette";
import { applyNativePalette, colors } from "./theme";

import { otherTheme, readStoredTheme, resolveTheme, storeTheme, THEME_STORAGE_KEY } from "./themePreference";
export { otherTheme, readStoredTheme, resolveTheme, storeTheme, THEME_STORAGE_KEY } from "./themePreference";

const web = Platform.OS === "web";
const hasDocument = web && typeof document !== "undefined";
const systemQuery = () => (hasDocument && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: light)") : null);
const reducedMotionQuery = () => (hasDocument && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null);

// En nativo la preferencia guardada se lee de forma asíncrona: hasta entonces Root solo renderiza el fondo.
let state: { theme: ThemeName; ready: boolean } = { theme: "dark", ready: web };
let started = false;
let chosen = false;
let reduceMotionEnabled = false;
let activeAnim: Animated.CompositeAnimation | null = null;
let webTransitionTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

/** Duración tranquila y discreta de la transición entre tema claro y oscuro. */
export const THEME_TRANSITION_MS = 240;

/**
 * Valor animado compartido en nativo (`0 = dark`, `1 = light`).
 * Se actualiza únicamente mediante `Animated.timing(..., { useNativeDriver: false })` para animar
 * colores en las vistas nativas sin disparar ciclos extra de renderizado en React.
 */
export const themeAnim = new Animated.Value(0);

const cachedInterpolations: Partial<Record<ColorToken, string | Animated.AnimatedInterpolation<string>>> = {};

/**
 * Devuelve una referencia estable de color animado por token (`bg`, `surface`, `border`, `text`, etc.).
 * En Web reutiliza las variables CSS nativas (`var(--venti-*)`); en Android/iOS reutiliza una
 * interpolación memorizada entre `palettes.dark[token]` y `palettes.light[token]`.
 */
export const animatedColors = new Proxy({} as Record<ColorToken, string | Animated.AnimatedInterpolation<string>>, {
  get(_target, prop: string) {
    const token = prop as ColorToken;
    if (web) return colors[token];
    if (!cachedInterpolations[token]) {
      cachedInterpolations[token] = themeAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [palettes.dark[token], palettes.light[token]],
      });
    }
    return cachedInterpolations[token];
  },
});

function animateToTheme(theme: ThemeName, animate: boolean) {
  const targetValue = theme === "light" ? 1 : 0;
  if (web) {
    if (!hasDocument) return;
    if (webTransitionTimer) {
      clearTimeout(webTransitionTimer);
      webTransitionTimer = null;
    }
    if (animate && !reducedMotionQuery()?.matches) {
      document.documentElement.dataset.themeTransitioning = "true";
      webTransitionTimer = setTimeout(() => {
        if (hasDocument) delete document.documentElement.dataset.themeTransitioning;
        webTransitionTimer = null;
      }, THEME_TRANSITION_MS + 60);
    } else {
      delete document.documentElement.dataset.themeTransitioning;
    }
    return;
  }

  activeAnim?.stop();
  activeAnim = null;
  if (!animate || reduceMotionEnabled) {
    themeAnim.setValue(targetValue);
    return;
  }
  activeAnim = Animated.timing(themeAnim, {
    toValue: targetValue,
    duration: THEME_TRANSITION_MS,
    easing: Easing.out(Easing.cubic),
    useNativeDriver: false,
  });
  activeAnim.start(() => {
    activeAnim = null;
  });
}

function apply(theme: ThemeName, ready = state.ready, animate = false) {
  animateToTheme(theme, animate);
  if (hasDocument) {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    // La barra del navegador y barras del sistema en PWA acompañan el color de fondo de la página.
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    meta.content = palettes[theme].bg;
  } else {
    applyNativePalette(theme);
  }
  state = { theme, ready };
  listeners.forEach((listener) => listener());
}

// Se llama una sola vez al iniciar, antes del primer render: evita destellos del tema incorrecto.
// En la primera visita (sin preferencia guardada) sigue al sistema en vivo hasta que la persona elija.
export function initTheme() {
  if (started) return;
  started = true;
  if (web) {
    if (!hasDocument) return;
    const query = systemQuery();
    apply(resolveTheme(readStoredTheme(), Boolean(query?.matches)), true, false);
    query?.addEventListener?.("change", (event) => {
      if (!readStoredTheme()) apply(event.matches ? "light" : "dark", true, true);
    });
    return;
  }
  AccessibilityInfo.isReduceMotionEnabled()
    .then((enabled) => {
      reduceMotionEnabled = Boolean(enabled);
    })
    .catch(() => {});
  AccessibilityInfo.addEventListener?.("reduceMotionChanged", (enabled) => {
    reduceMotionEnabled = Boolean(enabled);
  });

  const system = () => Appearance.getColorScheme() === "light";
  apply(resolveTheme(null, system()), false, false);
  Appearance.addChangeListener(({ colorScheme }) => {
    if (!chosen) apply(colorScheme === "light" ? "light" : "dark", state.ready, state.ready);
  });
  void Promise.resolve()
    .then(() => storage.get(THEME_STORAGE_KEY))
    .catch(() => null)
    .then((stored) => {
      chosen = stored === "light" || stored === "dark";
      // La UI del sistema (teclado, alertas, selectores) también sigue la preferencia guardada.
      if (chosen) Appearance.setColorScheme?.(stored as ThemeName);
      apply(resolveTheme(stored, system()), true, false);
    });
}

/** Alterna el tema activo guardando la preferencia y aplicando transición suave entre paletas. */
export function setTheme(theme: ThemeName) {
  chosen = true;
  if (web) storeTheme(theme);
  else {
    void Promise.resolve()
      .then(() => storage.set(THEME_STORAGE_KEY, theme))
      .catch(() => undefined); // persistence is a convenience: the theme still applies for the session
    Appearance.setColorScheme?.(theme);
  }
  apply(theme, state.ready, state.theme !== theme);
}

export function useThemeMode() {
  const { theme, ready } = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
  return { theme, ready, toggle: () => setTheme(otherTheme(theme)) };
}
