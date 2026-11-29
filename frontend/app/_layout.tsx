export { default } from "../src/components/layout/Root";
import { router, type ErrorBoundaryProps } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Button, Card, Copy, Page, styles } from "../src/components/ui";
import { api } from "../src/services/api";

/**
 * Límite global de errores de Expo Router.
 * Restaura de forma segura la navegación en Web y nativo para evitar pantallas bloqueadas.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const [recovering, setRecovering] = useState(false);

  useEffect(() => {
    console.error(
      "[Venti ErrorBoundary]",
      error?.name ?? "Error",
      error?.message ?? "Error inesperado de renderizado",
    );
  }, [error]);

  const recover = async (forceLogin = false) => {
    if (recovering) return;
    setRecovering(true);
    try {
      if (forceLogin) {
        await api.clear().catch(() => {});
      }
      await retry();
      if (forceLogin || !api.hasSession()) {
        // Si la sesión ya no existe o se forzó reinicio de acceso, nunca reintenta una ruta privada.
        setTimeout(() => {
          try {
            if (Platform.OS !== "web" && router.canDismiss()) {
              router.dismissAll();
            }
            router.replace("/login");
          } catch {
            // Si el contenedor ya redirigió tras retry(), evita duplicar errores.
          }
        }, 0);
      }
    } finally {
      setRecovering(false);
    }
  };

  return (
    <SafeAreaProvider>
      <Page title="No pudimos mostrar esta pantalla">
        <Card>
          <Copy>Ocurrió un problema. Intentá abrirla nuevamente.</Copy>
          <View style={styles.row}>
            <Button
              title="Reintentar"
              disabled={recovering}
              onPress={() => void recover(false)}
            />
            <Button
              title="Ir al inicio de sesión"
              secondary
              disabled={recovering}
              onPress={() => void recover(true)}
            />
          </View>
        </Card>
      </Page>
    </SafeAreaProvider>
  );
}
