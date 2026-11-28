import { Slot } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "../../contexts/AuthContext";
import { colors } from "../ui";
import { initTheme, useThemeMode } from "../ui/themeMode";
import { installWebStyles } from "./webStyles";

installWebStyles();
initTheme();

/**
 * Raíz de navegación global.
 * Nunca desmonta `<Slot />` al alternar entre modo claro y oscuro para preservar formularios,
 * filtros y posición de scroll; en nativo los componentes suscriptos a `useThemeMode` se
 * re-renderizan en el acto usando la paleta actualizada en `colors` y `styles`.
 */
export default function Root() {
  const { theme, ready } = useThemeMode();
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style={theme === "dark" ? "light" : "dark"} />
        {ready ? <Slot /> : <View style={{ flex: 1, backgroundColor: colors.bg }} />}
      </AuthProvider>
    </SafeAreaProvider>
  );
}
