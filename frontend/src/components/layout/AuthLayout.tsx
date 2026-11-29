// Layout contenedor para pantallas de autenticación con identidad visual Venti y botón flotante de retorno.
import { Slot, router, usePathname } from "expo-router";
import { useEffect } from "react";
import { Animated, BackHandler, Platform, Pressable, Text } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../../contexts/AuthContext";
import { useKeyboardState } from "../../hooks/useKeyboardState";
import { colors, radius, shadows, ThemeToggle } from "../ui";
import { animatedColors, useThemeMode } from "../ui/themeMode";
import { ArrowBackIcon } from "../ui/icons";
import { VentiLogo } from "../ui/logo";

export default function AuthLayout() {
  useThemeMode();
  const auth = useAuth();
  const path = usePathname();
  const insets = useSafeAreaInsets();
  const { keyboardVisible } = useKeyboardState();
  // Mostrar botón volver flotante en pantallas secundarias de autenticación (oculto mientras el teclado esté abierto)
  const isRootAuth = path === "/login" || path === "/(auth)/login";
  const canReturn = !isRootAuth && (Platform.OS === "web" || !keyboardVisible);

  // Evita que el botón físico Atrás en Android vuelva a rutas privadas tras cerrar sesión.
  useEffect(() => {
    if (Platform.OS === "web" || !isRootAuth || auth.user) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (router.canGoBack()) {
        BackHandler.exitApp();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isRootAuth, auth.user]);

  return (
    <Animated.View style={{ flex: 1, backgroundColor: animatedColors.bg }}>
      <SafeAreaView style={{ flex: 1, backgroundColor: "transparent" }}>
        <Animated.View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 20,
            paddingVertical: 12,
            borderBottomWidth: 1,
            borderColor: animatedColors.border,
            backgroundColor: animatedColors.surface,
          }}
        >
          <VentiLogo size={28} />
          <ThemeToggle />
        </Animated.View>
        <Slot />
        {canReturn && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Volver al inicio de sesión"
            onPress={() => router.replace("/login")}
            style={({ pressed }) => ({
              position: "absolute",
              bottom: Math.max(insets.bottom + 16, 20),
              left: 20,
              zIndex: 95,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              minHeight: 46,
              paddingVertical: 10,
              paddingHorizontal: 18,
              borderRadius: radius.pill,
              backgroundColor: pressed ? colors.surfaceHover : colors.surface,
              borderWidth: 1,
              borderColor: colors.borderStrong,
              boxShadow: shadows.card,
            })}
          >
            <ArrowBackIcon color={colors.accent} size={18} />
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: "700" }}>
              Volver
            </Text>
          </Pressable>
        )}
      </SafeAreaView>
    </Animated.View>
  );
}
