import { Slot } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Animated } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "../../contexts/AuthContext";
import { animatedColors, initTheme, useThemeMode } from "../ui/themeMode";
import { installWebStyles } from "./webStyles";

installWebStyles();
initTheme();

/**
 * Raíz de navegación global.
 * Nunca desmonta `<Slot />` al alternar entre modo claro y oscuro para preservar formularios,
 * filtros y posición de scroll; en nativo los componentes suscriptos a `useThemeMode` se
 * re-renderizan en el acto usando la paleta actualizada y `animatedColors` interpola suavemente.
 */
export default function Root() {
  const { theme, ready } = useThemeMode();
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style={theme === "dark" ? "light" : "dark"} />
        {ready ? <Slot /> : <Animated.View style={{ flex: 1, backgroundColor: animatedColors.bg }} />}
      </AuthProvider>
    </SafeAreaProvider>
  );
}
