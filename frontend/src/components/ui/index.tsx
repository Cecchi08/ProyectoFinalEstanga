import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type PropsWithChildren, type ReactNode } from "react";
import {
  ActivityIndicator,
  Animated,
  AppState,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type DimensionValue,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Svg, { Circle, Defs, LinearGradient, Line, Path, Rect, Stop } from "react-native-svg";
import { useKeyboardOverlap } from "../../hooks/useKeyboardState";
import { getServerNow } from "../../services/http";
import type { Pagination } from "../../types/api";
import { fieldError, inferRules, type Rule } from "../../utils/validation";
import { shouldShowBackToTop } from "./scroll";
import { colors, onNativePalette, palettes, radius, shadows, type } from "./theme";
import { animatedColors, useThemeMode } from "./themeMode";
import { MoonIcon, SunIcon } from "./icons";
export { colors, fonts, radius, shadows, space, type } from "./theme";
export { DateTimeField, type DateTimeMode } from "./DateTimeField";
export { useReducedMotion } from "../../hooks/useReducedMotion";
export { useDebouncedValue } from "../../hooks/useDebouncedValue";

export function useBento() {
  const { width } = useWindowDimensions();
  const compact = width < 380;
  const mobile = width < 720;
  const tablet = width >= 720 && width < 1024;
  const desktop = width >= 1024;
  const columns = desktop ? 3 : tablet ? 2 : 1;
  const cell = (span = 1, total = columns): ViewStyle => {
    if (mobile || total <= 1 || span >= total) {
      return { width: "100%", minWidth: 0, maxWidth: "100%", flexShrink: 1 };
    }
    const gap = 16;
    const usableSpan = Math.min(span, total);
    const basis = Math.floor(((width - 44 - gap * (total - 1)) / total) * usableSpan);
    return {
      flexGrow: usableSpan,
      flexShrink: 1,
      flexBasis: Math.max(240, basis),
      minWidth: 0,
      maxWidth: "100%",
    };
  };
  return {
    width,
    compact,
    mobile,
    tablet,
    desktop,
    isCompact: compact,
    isMobile: mobile,
    isTablet: tablet,
    isDesktop: desktop,
    columns,
    cols: columns,
    cell,
  };
}

const buildStyles = () => ({
  page: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 26,
    // Espacio debajo del último control para que el botón flotante "Volver arriba" nunca lo tape.
    paddingBottom: 96,
    gap: 20,
    width: "100%",
    maxWidth: 1240,
    alignSelf: "center",
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: 20,
    gap: 12,
    minWidth: 0,
    maxWidth: "100%",
    flexShrink: 1,
    boxShadow: shadows.card,
  },
  cardFeatured: {
    backgroundColor: colors.featuredBg,
    borderWidth: 1,
    borderColor: colors.featuredBorder,
    borderRadius: radius.xl,
    padding: 22,
    gap: 14,
    minWidth: 0,
    maxWidth: "100%",
    flexShrink: 1,
    boxShadow: shadows.card,
  },
  cardSubtle: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: 18,
    gap: 10,
    minWidth: 0,
    maxWidth: "100%",
    flexShrink: 1,
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    alignItems: "center",
    minWidth: 0,
    maxWidth: "100%",
  },
  formRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    alignItems: "flex-start",
    minWidth: 0,
    maxWidth: "100%",
  },
  between: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    maxWidth: "100%",
  },
  grow: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 220,
    minWidth: 0,
    maxWidth: "100%",
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    alignSelf: "flex-start",
  },
  badgeMuted: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    alignSelf: "flex-start",
  },
  bentoGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 16,
    alignItems: "stretch",
    width: "100%",
    minWidth: 0,
  },
  title: { color: colors.text, ...type.title },
  heading: { color: colors.text, ...type.heading },
  subheading: { color: colors.text, ...type.subheading },
  text: { color: colors.text, ...type.body },
  muted: { color: colors.muted, ...type.small },
  label: { color: colors.muted, ...type.label },
  metric: { color: colors.text, ...type.metric },
  input: {
    color: colors.text,
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    minHeight: 48,
    minWidth: 0,
    maxWidth: "100%",
  },
} as const);

export const styles = StyleSheet.create(buildStyles());

// Se aplica en cada <Switch> para usar los colores de marca en lugar del estilo por defecto de la plataforma.
const buildSwitchColors = () => ({
  trackColor: { false: colors.borderStrong, true: colors.accentBorder },
  thumbColor: colors.primary,
  ios_backgroundColor: colors.borderStrong,
});
export const switchColors = buildSwitchColors();

// iOS/Android: al cambiar de tema se rellenan los tokens; estos objetos compartidos se reconstruyen desde ellos.
onNativePalette(() => {
  Object.assign(styles, StyleSheet.create(buildStyles()));
  Object.assign(switchColors, buildSwitchColors());
});

import { useReducedMotion } from "../../hooks/useReducedMotion";

type Focusable = { setAttribute(name: string, value: string): void; focus(options?: { preventScroll?: boolean }): void };
const PageScrollContext = createContext<{ scrollToTarget(target: unknown): void } | null>(null);
const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);

export function BackToTop({ onPress }: { onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Volver arriba"
      onPress={onPress}
      style={({ pressed }) => ({
        position: "absolute",
        right: 18,
        bottom: 18,
        width: 46,
        height: 46,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.primaryHover,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? colors.primaryPressed : colors.primary,
        boxShadow: shadows.primary,
      })}
    >
      <Text aria-hidden style={{ color: colors.onPrimary, fontSize: 20, lineHeight: 22, fontWeight: "800" }}>
        ↑
      </Text>
    </Pressable>
  );
}

/**
 * Contenedor estándar de página con scroll, transición suave de tema, protección de teclado
 * multiplataforma (`KeyboardAvoidingView` en iOS + compensación dinámica por solapamiento real
 * en Android sin doble relleno) y desplazamiento automático hacia el campo enfocado.
 */
export function Page({
  title,
  subtitle,
  eyebrow = "VENTI · LIVE PLATFORM",
  actions,
  children,
}: PropsWithChildren<{ title: string; subtitle?: string; eyebrow?: string; actions?: ReactNode }>) {
  useThemeMode();
  const pageContainer = useRef<View>(null);
  const scroller = useRef<ScrollView>(null);
  const header = useRef<View>(null);
  const [showTop, setShowTop] = useState(false);
  const reduceMotion = useReducedMotion();
  const { keyboardVisible, overlap } = useKeyboardOverlap(pageContainer);
  const { compact, mobile } = useBento();
  const scrollToTarget = useCallback((target: unknown) => {
    if (Platform.OS === "web" || !target) return;
    const run = () => {
      const responder = scroller.current as unknown as {
        scrollResponderScrollNativeHandleToKeyboard?: (node: unknown, offset: number, preventNegative?: boolean) => void;
      } | null;
      try {
        responder?.scrollResponderScrollNativeHandleToKeyboard?.(target, 112, true);
      } catch {
        // Algunos entornos virtuales de test no implementan handle nativo de scroll.
      }
    };
    const t = setTimeout(run, Platform.OS === "android" ? 180 : 60);
    return () => clearTimeout(t);
  }, []);
  const scrollApi = useMemo(() => ({ scrollToTarget }), [scrollToTarget]);
  const backToTop = () => {
    scroller.current?.scrollTo({ y: 0, animated: !reduceMotion });
    // El botón desaparece arriba: mueve el foco al título de la página en lugar de perderlo.
    if (Platform.OS === "web" && header.current) {
      const node = header.current as unknown as Focusable;
      node.setAttribute("tabindex", "-1");
      node.focus({ preventScroll: true });
    }
  };
  const extraBottom = Platform.OS === "android" && keyboardVisible ? overlap + 24 : 0;
  return (
    <PageScrollContext.Provider value={scrollApi}>
      <Animated.View ref={pageContainer} style={{ flex: 1, backgroundColor: animatedColors.bg }}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          enabled={Platform.OS === "ios"}
          style={{ flex: 1 }}
        >
          <ScrollView
            ref={scroller}
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={[
              styles.page,
              compact ? { paddingHorizontal: 14, paddingTop: 18, gap: 12 } : mobile ? { paddingHorizontal: 16, paddingTop: 20, gap: 16 } : null,
              extraBottom > 0 ? { paddingBottom: 96 + extraBottom } : null,
            ]}
            scrollEventThrottle={32}
            onScroll={(event) => setShowTop(shouldShowBackToTop(event.nativeEvent.contentOffset.y))}
          >
            <Animated.View
              ref={header}
              style={{
                flexDirection: mobile ? "column" : "row",
                justifyContent: "space-between",
                alignItems: mobile ? "flex-start" : "flex-end",
                gap: 12,
                paddingBottom: 14,
                borderBottomWidth: 1,
                borderColor: animatedColors.border,
              }}
            >
              <View style={{ gap: 4, flexShrink: 1, minWidth: 0, maxWidth: "100%" }}>
                <View aria-hidden style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={{ width: 8, height: 8, borderRadius: radius.pill, backgroundColor: colors.primary }} />
                  <Text style={{ color: colors.accentText, fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase" }}>
                    {eyebrow}
                  </Text>
                </View>
                <Animated.Text accessibilityRole="header" style={[styles.title, { color: animatedColors.text }, !mobile && type.hero, compact && { fontSize: 22, lineHeight: 28 }]}>
                  {title}
                </Animated.Text>
                {subtitle && (
                  <Animated.Text style={[styles.muted, { color: animatedColors.muted, fontSize: 14, lineHeight: 20, maxWidth: 680 }]}>
                    {subtitle}
                  </Animated.Text>
                )}
              </View>
              {actions ? <View style={[styles.row, { flexShrink: 1 }]}>{actions}</View> : null}
            </Animated.View>
            {children}
          </ScrollView>
        </KeyboardAvoidingView>
        {showTop && (Platform.OS === "web" || !keyboardVisible) && <BackToTop onPress={backToTop} />}
      </Animated.View>
    </PageScrollContext.Provider>
  );
}

const bentoCardData = Platform.OS === "web" ? { dataSet: { bentoCard: "true" } } : {};
const bentoMediaData = Platform.OS === "web" ? { dataSet: { bentoMedia: "true" } } : {};

export function Card({
  children,
  variant = "default",
  flush = false,
  style,
}: PropsWithChildren<{
  variant?: "default" | "featured" | "subtle";
  flush?: boolean;
  style?: StyleProp<ViewStyle>;
}>) {
  useThemeMode();
  const { compact, mobile } = useBento();
  const base =
    variant === "featured"
      ? styles.cardFeatured
      : variant === "subtle"
        ? styles.cardSubtle
        : styles.card;
  const animatedBg =
    variant === "featured"
      ? animatedColors.featuredBg
      : variant === "subtle"
        ? animatedColors.surfaceAlt
        : animatedColors.surface;
  const animatedBorder = variant === "featured" ? animatedColors.featuredBorder : animatedColors.border;
  return (
    <Animated.View
      {...bentoCardData}
      style={[
        base,
        { backgroundColor: animatedBg, borderColor: animatedBorder },
        mobile && !flush ? { padding: 16 } : null,
        compact && !flush ? { padding: 14 } : null,
        flush ? { padding: 0, overflow: "hidden" } : null,
        style,
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function BentoGrid({ children, style }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  const { mobile } = useBento();
  return (
    <View
      style={[
        styles.bentoGrid,
        mobile ? { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", gap: 12 } : null,
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function SectionHeader({
  title,
  subtitle,
  icon,
  action,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  useThemeMode();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 4 }}>
      <View style={{ gap: 2, flexShrink: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View aria-hidden style={{ width: 4, height: 16, borderRadius: radius.pill, backgroundColor: colors.primary }} />
          {icon ? <View aria-hidden>{icon}</View> : null}
          <Animated.Text style={[styles.heading, { color: animatedColors.text }]}>{title}</Animated.Text>
        </View>
        {subtitle ? <Animated.Text style={[styles.muted, { color: animatedColors.muted }]}>{subtitle}</Animated.Text> : null}
      </View>
      {action}
    </View>
  );
}

export function StatTile({
  label,
  value,
  hint,
  featured = false,
}: {
  label: string;
  value: string | number;
  hint?: string;
  featured?: boolean;
}) {
  useThemeMode();
  const { mobile } = useBento();
  return (
    <View
      style={{
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        flexBasis: mobile ? "auto" : featured ? 260 : 185,
        width: mobile ? "100%" : undefined,
        maxWidth: "100%",
      }}
    >
      <Card variant={featured ? "featured" : "default"} style={{ flexGrow: 1, justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Copy muted>{label}</Copy>
          <View
            aria-hidden
            style={{
              width: 8,
              height: 8,
              borderRadius: radius.pill,
              backgroundColor: featured ? colors.primary : colors.borderStrong,
            }}
          />
        </View>
        <Text style={[styles.metric, featured && { fontSize: 30, lineHeight: 36, color: colors.accent }]}>
          {value}
        </Text>
        {hint ? <Text style={styles.muted}>{hint}</Text> : null}
      </Card>
    </View>
  );
}

// Portada musical curada: muestra la foto real cuando existe, o una ilustración de escenario/estudio si falta.
const hashSeed = (text: string) => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
};

export const MusicalCover = memo(function MusicalCover({
  uri,
  alt,
  kind = "concert",
  height = 180,
  badge,
  subBadge,
}: {
  uri?: string | null;
  alt: string;
  kind?: "concert" | "venue" | "artist" | "service";
  height?: number;
  badge?: string;
  subBadge?: string;
}) {
  const { theme } = useThemeMode();
  const pal = palettes[theme];
  const isDark = theme === "dark";
  const coverBg = isDark ? "#141417" : pal.surfaceAlt;
  const coverMid = isDark ? "#1B1B20" : pal.surface;
  const coverEnd = isDark ? "#232329" : pal.surfaceHover;
  const gridStroke = isDark ? "#383842" : pal.borderStrong;
  const cardFill = isDark ? "#18181C" : pal.surface;
  const badgeBg = isDark ? "rgba(17, 17, 19, 0.90)" : "rgba(255, 255, 255, 0.92)";
  const badgeBorder = isDark ? "#383842" : pal.borderStrong;
  const badgeText = pal.text;
  const subBadgeBg = isDark ? "rgba(25, 25, 29, 0.90)" : pal.accentSoft;
  const subBadgeBorder = isDark ? "#5C4B1B" : pal.accentBorder;
  const subBadgeText = isDark ? "#F7CE5B" : pal.accentText;

  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [uri]);
  const seed = hashSeed(alt || kind);
  const bars = Array.from({ length: 18 }, (_, index) => {
    const wave = Math.sin((index + (seed % 7)) * 0.75) * 0.4 + 0.55;
    return Math.round(24 + wave * 68);
  });
  return (
    <View
      {...bentoMediaData}
      style={{
        width: "100%",
        height,
        borderRadius: radius.lg,
        overflow: "hidden",
        backgroundColor: coverBg,
        borderWidth: 1,
        borderColor: colors.border,
        position: "relative",
      }}
    >
      {uri && !imgFailed ? (
        <>
          <Image
            source={{ uri }}
            accessibilityLabel={alt}
            resizeMode="cover"
            onError={() => setImgFailed(true)}
            style={{ width: "100%", height: "100%" }}
          />
          <View
            aria-hidden
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: 52,
              backgroundColor: isDark ? "rgba(17, 17, 19, 0.52)" : "rgba(22, 22, 24, 0.28)",
            }}
          />
        </>
      ) : (
        <View aria-hidden style={{ width: "100%", height: "100%" }}>
          <Svg width="100%" height="100%" viewBox="0 0 400 200" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id={`bg-${theme}-${seed}`} x1="0" y1="0" x2="1" y2="1">
                <Stop offset="0%" stopColor={coverBg} />
                <Stop offset="55%" stopColor={coverMid} />
                <Stop offset="100%" stopColor={coverEnd} />
              </LinearGradient>
              <LinearGradient id={`glow-${theme}-${seed}`} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={pal.primary} stopOpacity={isDark ? "0.18" : "0.28"} />
                <Stop offset="100%" stopColor={pal.primary} stopOpacity="0.0" />
              </LinearGradient>
            </Defs>
            <Rect width="400" height="200" fill={`url(#bg-${theme}-${seed})`} />
            {/* Architectural grid lines */}
            <Line x1="0" y1="50" x2="400" y2="50" stroke={gridStroke} strokeWidth="0.7" strokeOpacity={isDark ? "0.6" : "0.35"} />
            <Line x1="0" y1="100" x2="400" y2="100" stroke={gridStroke} strokeWidth="0.7" strokeOpacity={isDark ? "0.6" : "0.35"} />
            <Line x1="0" y1="150" x2="400" y2="150" stroke={gridStroke} strokeWidth="0.7" strokeOpacity={isDark ? "0.6" : "0.35"} />
            <Line x1="100" y1="0" x2="100" y2="200" stroke={gridStroke} strokeWidth="0.7" strokeOpacity={isDark ? "0.5" : "0.28"} />
            <Line x1="200" y1="0" x2="200" y2="200" stroke={gridStroke} strokeWidth="0.7" strokeOpacity={isDark ? "0.5" : "0.28"} />
            <Line x1="300" y1="0" x2="300" y2="200" stroke={gridStroke} strokeWidth="0.7" strokeOpacity={isDark ? "0.5" : "0.28"} />
            {kind === "concert" && (
              <>
                <Path d="M 80 0 L 10 200 L 170 200 Z" fill={`url(#glow-${theme}-${seed})`} />
                <Path d="M 310 0 L 220 200 L 390 200 Z" fill={`url(#glow-${theme}-${seed})`} />
                {bars.map((barHeight, i) => (
                  <Rect
                    key={i}
                    x={34 + i * 19}
                    y={168 - barHeight}
                    width={10}
                    height={barHeight}
                    rx={3}
                    fill={i % 6 === 0 ? pal.danger : i % 3 === 0 ? pal.primary : gridStroke}
                    opacity={0.85}
                  />
                ))}
              </>
            )}
            {kind === "venue" && (
              <>
                <Rect x="44" y="34" width="312" height="132" rx="14" stroke={gridStroke} strokeWidth="1.5" fill={cardFill} fillOpacity="0.7" />
                <Rect x="74" y="54" width="110" height="92" rx="8" stroke={pal.accent} strokeWidth="1.5" fill={pal.primary} fillOpacity="0.16" />
                <Circle cx="268" cy="100" r="38" stroke={pal.accent} strokeWidth="1.5" fill={pal.primary} fillOpacity="0.12" />
                <Circle cx="268" cy="100" r="16" stroke={pal.danger} strokeWidth="1.5" fill="none" />
              </>
            )}
            {kind === "artist" && (
              <>
                <Circle cx="200" cy="100" r="72" stroke={gridStroke} strokeWidth="1.5" fill={cardFill} fillOpacity="0.7" />
                <Circle cx="200" cy="100" r="50" stroke={pal.accent} strokeWidth="1.5" fill="none" />
                <Circle cx="200" cy="100" r="28" stroke={pal.accentText} strokeWidth="1.5" fill={pal.primary} fillOpacity="0.18" />
                <Circle cx="200" cy="100" r="7" fill={pal.danger} />
              </>
            )}
            {kind === "service" && (
              <>
                {bars.slice(0, 12).map((barHeight, i) => (
                  <Rect
                    key={i}
                    x={52 + i * 26}
                    y={40}
                    width={12}
                    height={120}
                    rx={6}
                    fill={coverEnd}
                  />
                ))}
                {bars.slice(0, 12).map((barHeight, i) => (
                  <Circle
                    key={`knob-${i}`}
                    cx={58 + i * 26}
                    cy={60 + (barHeight % 75)}
                    r={6}
                    fill={i % 4 === 0 ? pal.danger : pal.primary}
                  />
                ))}
              </>
            )}
          </Svg>
        </View>
      )}
      {(badge || subBadge) && (
        <View
          aria-hidden
          style={{
            position: "absolute",
            top: 10,
            left: 10,
            right: 10,
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            minWidth: 0,
          }}
        >
          {badge ? (
            <View
              style={{
                flexShrink: 1,
                maxWidth: subBadge ? "48%" : "100%",
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: radius.pill,
                backgroundColor: badgeBg,
                borderWidth: 1,
                borderColor: badgeBorder,
              }}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{ color: badgeText, fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase", flexShrink: 1 }}
              >
                {badge}
              </Text>
            </View>
          ) : <View />}
          {subBadge ? (
            <View
              style={{
                flexShrink: 1,
                maxWidth: badge ? "58%" : "100%",
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: radius.pill,
                backgroundColor: subBadgeBg,
                borderWidth: 1,
                borderColor: subBadgeBorder,
              }}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{ color: subBadgeText, fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 0.6, flexShrink: 1 }}
              >
                {subBadge}
              </Text>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
});

export function Copy({
  children,
  muted = false,
  strong = false,
  size,
  weight,
  color,
  style,
}: PropsWithChildren<{
  muted?: boolean;
  strong?: boolean;
  size?: keyof typeof type;
  weight?: TextStyle["fontWeight"];
  color?: string;
  style?: StyleProp<TextStyle>;
}>) {
  useThemeMode();
  const dynamicColor = color ? { color } : { color: strong ? animatedColors.text : muted ? animatedColors.muted : animatedColors.text };
  return (
    <Animated.Text
      style={[
        muted ? styles.muted : styles.text,
        size ? type[size] : null,
        strong ? { fontWeight: "700" } : null,
        weight ? { fontWeight: weight } : null,
        dynamicColor,
        style,
      ]}
    >
      {children}
    </Animated.Text>
  );
}

export function Button({
  title,
  onPress,
  disabled = false,
  secondary = false,
  danger = false,
  positive = false,
}: {
  title: string;
  onPress(): void;
  disabled?: boolean;
  secondary?: boolean;
  danger?: boolean;
  positive?: boolean;
}) {
  useThemeMode();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const active = hovered && !disabled;
  const solid = danger ? colors.danger : positive ? colors.success : colors.primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => ({
        minHeight: 48,
        maxWidth: "100%",
        flexShrink: 1,
        alignSelf: secondary ? "flex-start" : undefined,
        paddingHorizontal: 18,
        paddingVertical: 11,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: secondary
          ? danger
            ? colors.dangerBorder
            : positive
              ? colors.successBorder
              : colors.borderStrong
          : danger
            ? colors.danger
            : positive
              ? colors.successBorder
              : colors.primaryHover,
        backgroundColor: secondary
          ? danger
            ? active || pressed
              ? colors.dangerBorder
              : colors.dangerSoft
            : positive
              ? active || pressed
                ? colors.successBorder
                : colors.successSoft
              : active || pressed
                ? colors.secondaryHover
                : colors.secondary
          : danger
            ? pressed || active
              ? colors.dangerHover
              : solid
            : positive
              ? pressed || active
                ? colors.success
                : solid
              : pressed
                ? colors.primaryPressed
                : active
                  ? colors.primaryHover
                  : solid,
        boxShadow: focused
          ? shadows.focus
          : !secondary && !danger && !positive && !disabled && active
            ? shadows.primary
            : undefined,
        opacity: disabled ? 0.55 : pressed && (secondary || danger || positive) ? 0.9 : 1,
        transform: [{ scale: pressed && !disabled ? 0.985 : 1 }],
        justifyContent: "center",
      })}
    >
      <Text
        style={{
          color: secondary
            ? danger
              ? colors.dangerText
              : positive
                ? colors.successText
                : colors.onSecondary
            : danger || positive
              ? colors.onDanger
              : colors.onPrimary,
          fontSize: 14,
          fontWeight: secondary ? "600" : "700",
          letterSpacing: 0.15,
          textAlign: "center",
        }}
      >
        {title}
      </Text>
    </Pressable>
  );
}

export function ThemeToggle({ compact = false }: { compact?: boolean } = {}) {
  const { theme, toggle } = useThemeMode();
  const [hovered, setHovered] = useState(false);
  const next = theme === "dark" ? "claro" : "oscuro";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Activar tema ${next}`}
      onPress={toggle}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        minHeight: compact ? 36 : 40,
        height: compact ? 36 : undefined,
        width: compact ? 36 : undefined,
        paddingHorizontal: compact ? 0 : 13,
        paddingVertical: compact ? 0 : 7,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: compact ? 0 : 8,
        borderRadius: compact ? radius.pill : radius.md,
        borderWidth: 1,
        borderColor: colors.borderStrong,
        backgroundColor: hovered ? colors.surfaceHover : colors.surface,
      }}
    >
      {theme === "dark" ? (
        <SunIcon size={compact ? 16 : 18} color={colors.text} />
      ) : (
        <MoonIcon size={compact ? 16 : 18} color={colors.text} />
      )}
      {!compact && <Text style={{ color: colors.text, fontSize: 13, fontWeight: "600" }}>{`Tema ${next}`}</Text>}
    </Pressable>
  );
}

// Un formulario registra sus campos para poder validarlos todos juntos antes de llamar a la API.
type FormApi = { submitted: boolean; register(id: string, check: () => string | null): () => void };
const FormContext = createContext<FormApi | null>(null);

export function useForm() {
  const validators = useRef(new Map<string, () => string | null>());
  const [submitted, setSubmitted] = useState(false);
  const api = useMemo<FormApi>(
    () => ({
      submitted,
      register(id, check) {
        validators.current.set(id, check);
        return () => validators.current.delete(id);
      },
    }),
    [submitted],
  );
  return {
    api,
    // Se llama primero dentro de action.run: lanza error para no enviar peticiones con campos inválidos.
    assertValid() {
      setSubmitted(true);
      const invalid = [...validators.current.values()].map((check) => check()).filter(Boolean).length;
      if (invalid) throw new Error(invalid === 1 ? "Revisá el campo marcado." : `Revisá los ${invalid} campos marcados.`);
    },
    // Reinicia el estado de validación y oculta errores previos.
    reset() {
      setSubmitted(false);
    },
  };
}

export function FormScope({ form, children }: PropsWithChildren<{ form: ReturnType<typeof useForm> }>) {
  return <FormContext.Provider value={form.api}>{children}</FormContext.Provider>;
}

export function useFormRegistration(id: string, check: () => string | null): boolean {
  const form = useContext(FormContext);
  useEffect(() => form?.register(id, check), [form, id, check]);
  return Boolean(form?.submitted);
}

// Un blur provocado al tocar un botón no debe mostrar su error (ni mover el layout) antes de que entre el clic:
// mientras el puntero está presionado en web, el error del blur espera a que se suelte.
let pointerDown = false;
if (Platform.OS === "web" && typeof document !== "undefined") {
  document.addEventListener("pointerdown", () => { pointerDown = true; }, true);
  document.addEventListener("pointerup", () => { pointerDown = false; }, true);
  document.addEventListener("pointercancel", () => { pointerDown = false; }, true);
}
const afterRelease = (show: () => void) => {
  if (!pointerDown) return show();
  document.addEventListener("pointerup", () => setTimeout(show, 0), { once: true });
};

function PasswordEyeIcon({ off, color }: { off: boolean; color: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path
        d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={12} r={3} stroke={color} strokeWidth={2} />
      {off && (
        <Line
          x1={2}
          y1={2}
          x2={22}
          y2={22}
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
        />
      )}
    </Svg>
  );
}

export function Field({
  label,
  required = false,
  rules,
  error,
  action,
  ...props
}: TextInputProps & { label: string; required?: boolean; rules?: Rule[]; error?: string; action?: ReactNode }) {
  useThemeMode();
  const form = useContext(FormContext);
  const pageScroll = useContext(PageScrollContext);
  const id = useId();
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const isPassword = Boolean(props.secureTextEntry);
  const [showPassword, setShowPassword] = useState(false);
  const value = typeof props.value === "string" ? props.value : "";
  const check = useRef(() => null as string | null);
  check.current = () => fieldError(value, { required, rules: rules ?? inferRules(label) });
  useEffect(() => form?.register(id, () => check.current()), [form, id]);
  const message = error ?? (touched || form?.submitted ? check.current() : null);
  const errorId = `${id}-error`;
  const inputBox = (
    <View
      style={
        action
          ? { position: "relative", flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0, justifyContent: "center" }
          : { position: "relative", width: "100%", justifyContent: "center" }
      }
    >
      <AnimatedTextInput
        accessibilityLabel={label}
        aria-required={required || undefined}
        aria-invalid={message ? true : undefined}
        aria-describedby={message ? errorId : undefined}
        placeholderTextColor={colors.muted}
        selectionColor={colors.accent}
        autoCapitalize="none"
        {...props}
        secureTextEntry={isPassword ? !showPassword : props.secureTextEntry}
        onFocus={(event) => {
          setFocused(true);
          pageScroll?.scrollToTarget(event.target);
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          afterRelease(() => setTouched(true));
          props.onBlur?.(event);
        }}
        style={[
          styles.input,
          { backgroundColor: animatedColors.surfaceAlt, color: animatedColors.text },
          isPassword ? { paddingRight: 44 } : null,
          props.multiline ? { minHeight: 84, textAlignVertical: "top" } : null,
          message ? { borderColor: colors.dangerBorder } : !focused ? { borderColor: animatedColors.borderStrong } : null,
          focused && { borderColor: message ? colors.dangerBorder : colors.focus, boxShadow: shadows.focus },
          props.style,
        ]}
      />
      {isPassword && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
          onPress={() => setShowPassword((prev) => !prev)}
          hitSlop={8}
          style={({ pressed }) => ({
            position: "absolute",
            right: 6,
            width: 36,
            height: 36,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: radius.sm,
            backgroundColor: pressed ? colors.surfaceHover : "transparent",
          })}
        >
          <PasswordEyeIcon off={!showPassword} color={showPassword ? colors.accent : colors.muted} />
        </Pressable>
      )}
    </View>
  );
  return (
    <View style={{ gap: 6, flexShrink: 1, minWidth: 0, maxWidth: "100%" }}>
      <Text style={[styles.label, focused && { color: colors.accentText }, message ? { color: colors.dangerText } : null]}>
        {label}
        {required ? <Text aria-hidden style={{ color: colors.accentText }}> *</Text> : null}
      </Text>
      {action ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, width: "100%", minWidth: 0 }}>
          {inputBox}
          {action}
        </View>
      ) : (
        inputBox
      )}
      {message ? (
        <Text nativeID={errorId} accessibilityLiveRegion="polite" style={{ color: colors.dangerText, ...type.small }}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}

type Tone = "success" | "error" | "warning" | "info";
const tones = (): Record<Tone, { color: string; border: string; text: string; soft: string; glyphColor: string; glyph: string }> => ({
  success: { color: colors.success, border: colors.successBorder, text: colors.successText, soft: colors.successSoft, glyphColor: "#FFFFFF", glyph: "✓" },
  error: { color: colors.danger, border: colors.dangerBorder, text: colors.dangerText, soft: colors.dangerSoft, glyphColor: colors.onDanger, glyph: "!" },
  warning: { color: colors.warning, border: colors.warningBorder, text: colors.warningText, soft: colors.warningSoft, glyphColor: colors.bg, glyph: "!" },
  info: { color: colors.info, border: colors.infoBorder, text: colors.infoText, soft: colors.infoSoft, glyphColor: colors.bg, glyph: "i" },
});

export function Notice({
  message,
  error = false,
  tone,
}: {
  message: string;
  error?: boolean;
  tone?: Tone;
}) {
  useThemeMode();
  if (!message) return null;
  const { color, border, text, soft, glyphColor, glyph } = tones()[error ? "error" : (tone ?? "success")];
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: radius.md,
        borderWidth: 1,
        borderLeftWidth: 4,
        borderColor: border,
        borderLeftColor: color,
        backgroundColor: soft,
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <Text
        aria-hidden
        style={{
          width: 20,
          height: 20,
          marginTop: 1,
          borderRadius: radius.pill,
          backgroundColor: color,
          color: glyphColor,
          fontSize: 12,
          lineHeight: 20,
          fontWeight: "800",
          textAlign: "center",
        }}
      >
        {glyph}
      </Text>
      <Text style={{ flex: 1, color: text, ...type.body }}>{message}</Text>
    </View>
  );
}

export function SkeletonBox({
  width = "100%",
  height = 20,
  borderRadius = radius.md,
  style,
}: {
  width?: DimensionValue;
  height?: DimensionValue;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useReducedMotion();
  const pulseAnim = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    if (reducedMotion) {
      pulseAnim.setValue(0.7);
      return;
    }
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 0.85,
          duration: 750,
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(pulseAnim, {
          toValue: 0.4,
          duration: 750,
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [pulseAnim, reducedMotion]);

  return (
    <Animated.View
      style={[
        {
          width,
          height,
          borderRadius,
          backgroundColor: colors.surfaceAlt,
          opacity: pulseAnim,
        },
        style,
      ]}
    />
  );
}

export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string; badge?: number | string }[];
  value: T;
  onChange(id: T): void;
}) {
  useThemeMode();
  const { mobile } = useBento();
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 6,
        padding: 4,
        borderRadius: radius.lg,
        backgroundColor: colors.surfaceAlt,
        borderWidth: 1,
        borderColor: colors.border,
        width: "100%",
        maxWidth: "100%",
      }}
    >
      {tabs.map((tab) => {
        const active = value === tab.id;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(tab.id)}
            style={({ pressed }) => ({
              minHeight: 40,
              paddingHorizontal: mobile ? 12 : 16,
              paddingVertical: 8,
              borderRadius: radius.md,
              backgroundColor: active
                ? colors.primary
                : pressed
                  ? colors.surfaceHover
                  : "transparent",
              borderWidth: 1,
              borderColor: active ? colors.primaryHover : "transparent",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            })}
          >
            <Text
              style={{
                color: active ? colors.onPrimary : colors.text,
                fontSize: 14,
                fontWeight: active ? "700" : "500",
              }}
            >
              {tab.label}
            </Text>
            {tab.badge !== undefined && (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: radius.pill,
                  backgroundColor: active ? "rgba(0,0,0,0.2)" : colors.surface,
                  borderWidth: 1,
                  borderColor: active ? "transparent" : colors.border,
                }}
              >
                <Text
                  style={{
                    color: active ? colors.onPrimary : colors.muted,
                    fontSize: 11,
                    fontWeight: "700",
                  }}
                >
                  {tab.badge}
                </Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

export function ResourceState({
  loading,
  error,
  empty,
  emptyMessage,
  retry,
  skeleton,
}: {
  loading: boolean;
  error: string;
  empty?: boolean;
  emptyMessage?: string;
  retry(): void;
  skeleton?: "card" | "list" | "table" | boolean;
}) {
  useThemeMode();
  if (loading) {
    if (skeleton === "card" || skeleton === true) {
      return (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel="Cargando"
          aria-busy={true}
          style={{ width: "100%", gap: 14, paddingVertical: 10 }}
        >
          <ActivityIndicator
            accessibilityLabel="Cargando"
            color={colors.accent}
            size="small"
            style={{ position: "absolute", opacity: 0, pointerEvents: "none" }}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14 }}>
            {[1, 2].map((i) => (
              <View
                key={i}
                style={{
                  flexGrow: 1,
                  flexBasis: 280,
                  padding: 16,
                  borderRadius: radius.lg,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface,
                  gap: 12,
                }}
              >
                <SkeletonBox height={140} borderRadius={radius.md} />
                <SkeletonBox width="70%" height={20} />
                <SkeletonBox width="45%" height={16} />
                <SkeletonBox width="30%" height={36} borderRadius={radius.md} />
              </View>
            ))}
          </View>
        </View>
      );
    }
    if (skeleton === "list") {
      return (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel="Cargando"
          aria-busy={true}
          style={{ width: "100%", gap: 10, paddingVertical: 10 }}
        >
          <ActivityIndicator
            accessibilityLabel="Cargando"
            color={colors.accent}
            size="small"
            style={{ position: "absolute", opacity: 0, pointerEvents: "none" }}
          />
          {[1, 2, 3].map((i) => (
            <View
              key={i}
              style={{
                padding: 14,
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface,
                gap: 8,
              }}
            >
              <SkeletonBox width="60%" height={18} />
              <SkeletonBox width="40%" height={14} />
            </View>
          ))}
        </View>
      );
    }
    return (
      <View style={{ paddingVertical: 28, alignItems: "center" }}>
        <ActivityIndicator accessibilityLabel="Cargando" color={colors.accent} size="large" />
      </View>
    );
  }
  return error ? (
    <Card>
      <Notice message={error} error />
      <Button title="Reintentar" onPress={retry} />
    </Card>
  ) : empty ? (
    <View
      style={{
        paddingVertical: 32,
        paddingHorizontal: 22,
        borderRadius: radius.lg,
        borderWidth: 1,
        borderStyle: "dashed",
        borderColor: colors.borderStrong,
        backgroundColor: colors.surfaceAlt,
        alignItems: "center",
        gap: 8,
      }}
    >
      <View
        aria-hidden
        style={{
          width: 36,
          height: 36,
          borderRadius: radius.md,
          backgroundColor: colors.primarySoft,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={{ color: colors.accent, fontSize: 18, fontWeight: "700" }}>♪</Text>
      </View>
      <Copy muted>{emptyMessage ?? "No hay resultados para mostrar."}</Copy>
    </View>
  ) : null;
}

export function Pager({
  pagination,
  onPage,
}: {
  pagination?: Pagination;
  onPage(page: number): void;
}) {
  useThemeMode();
  if (!pagination || pagination.total_pages < 2) return null;
  return (
    <View
      style={[
        styles.row,
        {
          justifyContent: "space-between",
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: radius.md,
          backgroundColor: colors.surface,
          borderWidth: 1,
          borderColor: colors.border,
        },
      ]}
    >
      <Button
        title="Anterior"
        secondary
        disabled={pagination.page <= 1}
        onPress={() => onPage(pagination.page - 1)}
      />
      <Copy strong>
        {pagination.page} / {pagination.total_pages}
      </Copy>
      <Button
        title="Siguiente"
        secondary
        disabled={pagination.page >= pagination.total_pages}
        onPress={() => onPage(pagination.page + 1)}
      />
    </View>
  );
}

export function useAction() {
  const lock = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    if (mounted.current) {
      setBusy(true);
      setError("");
      setMessage("");
    }
    try {
      await action();
    } catch (e) {
      if (mounted.current) {
        setError(
          e instanceof Error ? e.message : "No se pudo completar la operación.",
        );
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
      }
    }
  }, []);
  return { busy, error, message, setMessage, run };
}

export function ActionFeedback({
  action,
}: {
  action: ReturnType<typeof useAction>;
}) {
  return (
    <>
      <Notice message={action.error} error />
      <Notice message={action.message} />
      {action.busy && <ActivityIndicator accessibilityLabel="Procesando" color={colors.accent} />}
    </>
  );
}

export const dateLabel = (date: string | null | undefined) => {
  if (!date) return "—";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "—";
  try {
    return parsed.toLocaleString("es-AR", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "America/Argentina/Buenos_Aires",
    });
  } catch {
    return parsed.toLocaleString("es-AR", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }
};

export const money = (amount: string | number) =>
  `$ ${Number(amount).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const STATUS_LABELS: Record<string, string> = {
  // General / Publicación
  DRAFT: "Borrador",
  PENDING_REVIEW: "En revisión",
  PUBLISHED: "Publicado",
  ARCHIVED: "Archivado",
  FINISHED: "Finalizado",
  // Presupuestos, Cotizaciones y Propuestas
  REQUESTED: "Solicitado",
  SENT: "Enviado",
  PENDING: "Pendiente",
  ACCEPTED: "Aceptado",
  REJECTED: "Rechazado",
  EXPIRED: "Vencido",
  CANCELLED: "Cancelado",
  // Reservas y Compras
  HOLD: "Reserva temporal",
  CONFIRMED: "Confirmada",
  COMPLETED: "Completada",
  APPROVED: "Aprobado",
  REFUNDED: "Reembolsado",
  NONE: "Sin reembolso",
  // Entradas
  VALID: "Válida",
  USED: "Utilizada",
  // Usuarios y Organizaciones
  ACTIVE: "Activo",
  BLOCKED: "Suspendido",
  SUSPENDED: "Suspendida",
  DELETED: "Eliminado",
  // Integrantes y Fases
  OWNER: "Propietario",
  ADMIN: "Administrador",
  STAFF: "Equipo",
  MEMBER: "Integrante",
  VENUE: "Solo el espacio",
  ESTABLISHMENT: "Establecimiento completo",
  SETUP: "Armado",
  EVENT: "Evento",
  TEARDOWN: "Desarme",
};

export function statusLabel(status: string | null | undefined): string {
  if (!status) return "";
  return STATUS_LABELS[status] ?? status;
}

const FLOW_LABELS: Record<string, string> = {
  VENUE_TO_ARTIST: "Espacio físico → Artista",
  ARTIST_TO_VENUE: "Artista → Espacio físico",
  ORGANIZER_TO_ARTIST: "Organizador → Artista",
};

export function flowLabel(flow: string | null | undefined): string {
  if (!flow) return "";
  return FLOW_LABELS[flow] ?? flow;
}

export function QuantityStepper({
  label,
  value,
  min = 0,
  max,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max: number;
  disabled?: boolean;
  onChange(next: number): void;
}) {
  useThemeMode();
  const canDecrease = !disabled && value > min;
  const canIncrease = !disabled && value < max;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minWidth: 0, maxWidth: "100%" }}>
      <Copy muted size="small">
        {label}
      </Copy>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Disminuir ${label}`}
          accessibilityState={{ disabled: !canDecrease }}
          disabled={!canDecrease}
          onPress={() => onChange(Math.max(min, value - 1))}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            backgroundColor: pressed && canDecrease ? colors.secondaryHover : colors.secondary,
            opacity: canDecrease ? 1 : 0.45,
            alignItems: "center",
            justifyContent: "center",
          })}
        >
          <Text style={{ color: colors.onSecondary, fontSize: 18, fontWeight: "800" }}>−</Text>
        </Pressable>
        <View
          accessibilityLabel={label}
          style={{
            minWidth: 44,
            height: 44,
            paddingHorizontal: 10,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: value > 0 ? colors.accentBorder : colors.border,
            backgroundColor: value > 0 ? colors.accentSoft : colors.surfaceAlt,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: value > 0 ? colors.accentText : colors.text, fontSize: 15, fontWeight: "700" }}>
            {value}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Aumentar ${label}`}
          accessibilityState={{ disabled: !canIncrease }}
          disabled={!canIncrease}
          onPress={() => onChange(Math.min(max, value + 1))}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: canIncrease ? colors.primaryHover : colors.borderStrong,
            backgroundColor: canIncrease ? (pressed ? colors.primaryPressed : colors.primary) : colors.secondary,
            opacity: canIncrease ? 1 : 0.45,
            alignItems: "center",
            justifyContent: "center",
          })}
        >
          <Text style={{ color: canIncrease ? colors.onPrimary : colors.onSecondary, fontSize: 18, fontWeight: "800" }}>
            +
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

// Resincroniza el estado del recurso con el backend cuando la app vuelve al primer plano,
// la ventana recupera el foco o se restablece la conexión de red.
export function useHoldSync(enabled: boolean, onSync: () => void) {
  const syncRef = useRef(onSync);
  syncRef.current = onSync;

  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") syncRef.current();
    });
    const onWindowFocus = () => syncRef.current();
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.addEventListener("focus", onWindowFocus);
      window.addEventListener("online", onWindowFocus);
    }
    return () => {
      sub.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.removeEventListener("focus", onWindowFocus);
        window.removeEventListener("online", onWindowFocus);
      }
    };
  }, [enabled]);
}

// Indicador visual aproximado del tiempo restante de reserva temporal (HOLD).
// Nunca pausa, extiende ni modifica el HOLD en el cliente; el backend es la única autoridad.
export function HoldIndicator({
  expiresAt,
  active = true,
  onExpire,
}: {
  expiresAt?: string | null;
  active?: boolean;
  onExpire?: () => void;
}) {
  useThemeMode();
  const [nowMs, setNowMs] = useState(() => getServerNow());
  const notifiedExpire = useRef(false);
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;

  useEffect(() => {
    notifiedExpire.current = false;
  }, [expiresAt]);

  useEffect(() => {
    if (!active || !expiresAt) return;
    setNowMs(getServerNow());
    const timer = setInterval(() => {
      const current = getServerNow();
      setNowMs(current);
      const target = Date.parse(expiresAt);
      if (!Number.isNaN(target) && current >= target && !notifiedExpire.current) {
        notifiedExpire.current = true;
        expireRef.current?.();
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [active, expiresAt]);

  if (!active || !expiresAt) return null;
  const targetMs = Date.parse(expiresAt);
  if (Number.isNaN(targetMs)) return null;
  const remainingMs = targetMs - nowMs;
  const remainingMinutes = Math.max(0, Math.ceil(remainingMs / 60000));
  const formattedTarget = dateLabel(expiresAt);

  return (
    <View style={[styles.badge, { flexDirection: "row", alignItems: "center", gap: 6 }]}>
      <Copy size="small" color={colors.accentText} weight="700">
        {remainingMinutes > 0
          ? `Reserva temporal (~${remainingMinutes} min restantes · vence ${formattedTarget})`
          : `Reserva temporal por vencer (${formattedTarget})`}
      </Copy>
    </View>
  );
}

// Modal accesible reutilizable para confirmaciones críticas y lectura de condiciones legales.
export function ConfirmModal({
  visible,
  title,
  subtitle,
  children,
  confirmLabel,
  cancelLabel = "Cerrar",
  danger = false,
  busy = false,
  onConfirm,
  onClose,
}: PropsWithChildren<{
  visible: boolean;
  title: string;
  subtitle?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm?: () => void;
  onClose: () => void;
}>) {
  useThemeMode();
  if (!visible) return null;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!busy) onClose();
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        enabled={Platform.OS !== "web"}
        style={{ flex: 1 }}
      >
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(9, 9, 11, 0.72)",
          justifyContent: "center",
          alignItems: "center",
          padding: 18,
        }}
      >
        <Animated.View
          accessibilityRole="alert"
          style={{
            width: "100%",
            maxWidth: 540,
            maxHeight: "88%",
            backgroundColor: animatedColors.surface,
            borderRadius: radius.xl,
            borderWidth: 1,
            borderColor: animatedColors.borderStrong,
            padding: 20,
            gap: 14,
            boxShadow: shadows.card,
          }}
        >
          <View style={{ gap: 4 }}>
            <Animated.Text style={[styles.heading, { color: animatedColors.text }]}>{title}</Animated.Text>
            {subtitle ? <Animated.Text style={[styles.muted, { color: animatedColors.muted }]}>{subtitle}</Animated.Text> : null}
          </View>
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          <Animated.View style={[styles.row, { justifyContent: "flex-end", paddingTop: 6, borderTopWidth: 1, borderColor: animatedColors.border }]}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onClose}
              style={({ pressed }) => ({
                paddingVertical: 11,
                paddingHorizontal: 16,
                minHeight: 44,
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.borderStrong,
                backgroundColor: pressed ? colors.secondaryHover : colors.secondary,
                opacity: busy ? 0.5 : 1,
                justifyContent: "center",
              })}
            >
              <Text style={{ color: colors.onSecondary, fontWeight: "700", fontSize: 14 }}>
                {cancelLabel}
              </Text>
            </Pressable>
            {confirmLabel && onConfirm ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={onConfirm}
                style={({ pressed }) => ({
                  paddingVertical: 11,
                  paddingHorizontal: 18,
                  minHeight: 44,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: danger ? colors.danger : colors.primaryHover,
                  backgroundColor: danger
                    ? pressed
                      ? colors.dangerBorder
                      : colors.danger
                    : pressed
                      ? colors.primaryPressed
                      : colors.primary,
                  opacity: busy ? 0.55 : 1,
                  justifyContent: "center",
                })}
              >
                <Text style={{ color: danger ? colors.onDanger : colors.onPrimary, fontWeight: "700", fontSize: 14 }}>
                  {busy ? "Procesando..." : confirmLabel}
                </Text>
              </Pressable>
            ) : null}
          </Animated.View>
        </Animated.View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
