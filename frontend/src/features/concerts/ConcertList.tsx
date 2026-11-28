import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { useAuth } from "../../contexts/AuthContext";
import { usePreferences } from "../../contexts/PreferencesContext";
import {
  BentoGrid,
  Button,
  Card,
  Copy,
  DateTimeField,
  Field,
  MusicalCover,
  Notice,
  Page,
  Pager,
  ResourceState,
  SectionHeader,
  colors,
  dateLabel,
  money,
  statusLabel,
  styles,
  useBento,
} from "../../components/ui";
import { Select } from "../../components/ui/Select";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useResource } from "../../hooks/useResource";
import { getServerNow, query } from "../../services/http";
import type { Concert } from "../../types/api";
import { fromArgDateTimeToUtcIso, toArgDateParts } from "../marketplace/time";
import { concertEffectiveEndMs, isConcertAvailableInCatalog } from "./availability";
import { lineup, place } from "./ConcertDetail";

const PRICE = /^\d+(\.\d{1,2})?$/;

// Tarjeta individual de concierto con diferenciación visual destacada para recomendaciones.
export const ConcertCard = memo(function ConcertCard({
  concert,
  manage = false,
  reason,
  featured = false,
}: {
  concert: Concert;
  manage?: boolean;
  reason?: string;
  featured?: boolean;
}) {
  const { can } = useAuth();
  const { desktop, mobile } = useBento();
  const isHero = featured && desktop;
  const isRecommendation = Boolean(reason);
  return (
    <View
      style={{
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        flexBasis: mobile ? "auto" : isHero ? 560 : 320,
        width: mobile ? "100%" : undefined,
        maxWidth: "100%",
      }}
    >
      <Card
        variant={isRecommendation ? "featured" : isHero ? "featured" : "default"}
        style={{
          flexGrow: 1,
          justifyContent: "space-between",
          borderColor: isRecommendation ? colors.accentBorder : undefined,
          borderWidth: isRecommendation ? 1.5 : 1,
        }}
      >
        <View style={{ gap: 10, minWidth: 0 }}>
          {isRecommendation && (
            <View
              style={{
                alignSelf: "flex-start",
                paddingVertical: 3,
                paddingHorizontal: 8,
                borderRadius: 6,
                backgroundColor: colors.accentSoft,
                borderWidth: 1,
                borderColor: colors.accentBorder,
              }}
            >
              <Text style={{ color: colors.accentText, fontSize: 10, fontWeight: "800", letterSpacing: 0.8 }}>
                RECOMENDADO POR VENTI
              </Text>
            </View>
          )}
          <MusicalCover
            uri={concert.image_url}
            alt={concert.name}
            kind="concert"
            height={isHero ? 210 : 168}
            badge={statusLabel(concert.status)}
            subBadge={concert.genres?.[0]?.name}
          />
          <Text style={[styles.label, { color: colors.accentText }]}>
            {dateLabel(concert.start_datetime)} · {statusLabel(concert.status)}
          </Text>
          <Text style={[styles.subheading, isHero && { fontSize: 22, lineHeight: 28 }]}>
            {concert.name}
          </Text>
          <View style={{ gap: 4 }}>
            <Copy strong>{lineup(concert)}</Copy>
            <Copy muted>{place(concert)}</Copy>
          </View>
          {reason && (
            <View
              style={{
                paddingVertical: 8,
                paddingHorizontal: 12,
                borderRadius: 10,
                backgroundColor: colors.surfaceAlt,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Copy size="small">{reason}</Copy>
            </View>
          )}
        </View>
        <View
          style={{
            gap: 10,
            paddingTop: 10,
            borderTopWidth: 1,
            borderColor: colors.border,
          }}
        >
          {concert.price_from != null && (
            <Text style={[styles.text, { fontWeight: "700", color: colors.accent }]}>
              Desde {money(concert.price_from)}
            </Text>
          )}
          <View style={styles.row}>
            <Button
              title={manage ? `Gestionar ${concert.name}` : `Ver ${concert.name}`}
              secondary
              onPress={() =>
                router.push(
                  manage ? `/organizer/${concert.id}` : `/concerts/${concert.id}`,
                )
              }
            />
            {manage && (
              <Button
                title={`Estadísticas de ${concert.name}`}
                secondary
                onPress={() =>
                  router.push(
                    `${can("statistics.global") ? "/admin" : "/organizer"}/statistics?concert_id=${concert.id}`,
                  )
                }
              />
            )}
          </View>
        </View>
      </Card>
    </View>
  );
});

export default function ConcertList({
  mode = "discover",
}: {
  mode?: "discover" | "organizer" | "admin";
}) {
  const [page, setPage] = useState(1);
  const { can } = useAuth();
  const preferences = usePreferences();
  const recActive =
    mode === "discover" &&
    preferences.enabled === true &&
    !preferences.loading &&
    !preferences.saving;
  const recResource = useResource<{
    enabled: boolean;
    recommendations: { concert: Concert; reason: string }[];
  }>(recActive ? "/recommendations" : null);
  const recs = recResource.result?.data?.recommendations ?? [];
  const recsOff =
    mode === "discover" &&
    (preferences.enabled === false ||
      (recActive && recResource.result?.data.enabled === false));

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Record<string, string>>({});
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [expanded, setExpanded] = useState(false);
  const [invalid, setInvalid] = useState("");
  // Debounce de 350 ms para ejecutar la búsqueda automática sin disparar una petición por cada tecla.
  const debouncedDraft = useDebouncedValue(draft, 350);

  // Detecta inmediatamente si hay algún filtro activo para ocultar recomendaciones y priorizar resultados.
  const hasActiveFilters = useMemo(
    () =>
      Object.values(draft).some((v) => v.trim() !== "") ||
      Object.values(filters).some((v) => v.trim() !== ""),
    [draft, filters],
  );

  // Normaliza y valida los filtros antes de enviarlos al backend para evitar parámetros incompletos o inválidos.
  const commitFilters = useCallback(
    (source: Record<string, string>, close = false) => {
      const min = source.min_price?.trim() ?? "";
      const max = source.max_price?.trim() ?? "";
      if ([min, max].some((value) => value && !PRICE.test(value))) {
        setInvalid("Los precios son números con hasta dos decimales, sin signo $.");
        return;
      }
      if (min && max && Number(min) > Number(max)) {
        setInvalid("El precio mínimo no puede superar al máximo.");
        return;
      }
      if (source.date_from && source.date_to && source.date_from > source.date_to) {
        setInvalid("La fecha desde no puede ser posterior a la fecha hasta.");
        return;
      }
      setInvalid("");
      const next: Record<string, string> = {};
      for (const [key, val] of Object.entries(source)) {
        const trimmed = val.trim();
        if (!trimmed) continue;
        if (key === "date_from") {
          const ymd = toArgDateParts(trimmed)?.dateStr ?? trimmed;
          next.date_from = fromArgDateTimeToUtcIso(ymd, "00:00");
        } else if (key === "date_to") {
          const ymd = toArgDateParts(trimmed)?.dateStr ?? trimmed;
          next.date_to = new Date(`${ymd}T23:59:59.999-03:00`).toISOString();
        } else {
          next[key] = trimmed;
        }
      }
      // Evita solicitudes duplicadas si el conjunto normalizado de filtros no cambió.
      if (query(filtersRef.current) !== query(next)) {
        setFilters(next);
        setPage(1);
      }
      if (close) setExpanded(false);
    },
    [],
  );

  useEffect(() => {
    commitFilters(debouncedDraft);
  }, [debouncedDraft, commitFilters]);

  const resource = useResource<Concert[]>(
    "/concerts" +
      query({
        limit: 12,
        ...filters,
        page,
        ...(mode === "organizer"
          ? { mine: "true" }
          : mode === "discover"
            ? { status: "PUBLISHED", active_only: "true" }
            : {}),
      }),
  );
  const [nowMs, setNowMs] = useState(() => getServerNow());
  const rawConcerts = resource.result?.data;
  // En cartelera pública filtramos de inmediato cualquier item en caché SWR cuya vigencia haya expirado
  // y programamos actualización silenciosa justo cuando vence el próximo concierto visible.
  const visibleConcerts = useMemo(() => {
    if (!rawConcerts) return [];
    if (mode !== "discover") return rawConcerts;
    return rawConcerts.filter((item) => isConcertAvailableInCatalog(item, nowMs));
  }, [mode, rawConcerts, nowMs]);

  useEffect(() => {
    if (mode !== "discover" || !rawConcerts?.length) return;
    const currentNow = getServerNow();
    setNowMs(currentNow);
    const hasExpiredInCache = rawConcerts.some((item) => !isConcertAvailableInCatalog(item, currentNow));
    if (hasExpiredInCache) {
      void resource.reload({ silent: true, bypassCache: true });
      return;
    }
    const nextExpiry = Math.min(
      ...rawConcerts.map((item) => Math.max(0, concertEffectiveEndMs(item) - currentNow)),
    );
    if (!Number.isFinite(nextExpiry) || nextExpiry > 3_600_000) return;
    const timer = setTimeout(() => {
      setNowMs(getServerNow());
      void resource.reload({ silent: true, bypassCache: true });
    }, Math.min(nextExpiry + 250, 3_600_000));
    return () => clearTimeout(timer);
  }, [mode, rawConcerts, resource.reload]);
  const totalPages = resource.result?.pagination?.total_pages;
  useEffect(() => {
    if (totalPages !== undefined && totalPages >= 1 && page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);
  // Actualiza un campo del borrador de filtros.
  const set = (key: string, value: string) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  // min_price/max_price coinciden con conciertos que tengan al menos un tipo de entrada activo dentro del rango.
  const apply = (close = false) => commitFilters(draft, close);
  return (
    <Page
      eyebrow={
        mode === "discover"
          ? "VENTI · CARTELERA"
          : mode === "organizer"
            ? "VENTI · PANEL DE ORGANIZADOR"
            : "VENTI · GESTIÓN GLOBAL"
      }
      title={
        mode === "discover"
          ? "Cartelera de Conciertos"
          : mode === "organizer"
            ? "Mis conciertos"
            : "Todos los conciertos"
      }
      subtitle={
        mode === "discover"
          ? "Explorá la cartelera completa en vivo y recibí recomendaciones personalizadas de Venti."
          : "Música en vivo. Experiencias que quedan."
      }
      actions={
        mode !== "discover" ? (
          <>
            <Button
              title="Ver estadísticas"
              secondary
              onPress={() =>
                router.push(
                  can("statistics.global")
                    ? "/admin/statistics"
                    : "/organizer/statistics",
                )
              }
            />
            <Button
              title="Crear concierto"
              onPress={() => router.push("/organizer/new")}
            />
          </>
        ) : undefined
      }
    >
      {/* 1. FILTROS EN LA PARTE SUPERIOR DE LA PANTALLA */}
      <Card>
        <View style={styles.row}>
          <Field
            label="Buscar conciertos"
            placeholder="Nombre del show, artista o palabras clave..."
            value={draft.q ?? ""}
            onChangeText={(value) => set("q", value)}
            onSubmitEditing={() => apply()}
          />
        </View>
        <View style={styles.row}>
          <Button title="Buscar" onPress={() => apply()} />
          <Button
            title="Filtros"
            secondary
            onPress={() => setExpanded(!expanded)}
          />
          <Button
            title="Limpiar filtros"
            secondary
            onPress={() => {
              setDraft({});
              setFilters({});
              setInvalid("");
              setPage(1);
            }}
          />
        </View>
        {expanded && (
          <View
            style={{
              gap: 14,
              paddingTop: 12,
              borderTopWidth: 1,
              borderColor: colors.border,
            }}
          >
            <View style={styles.formRow}>
              <View style={styles.grow}>
                <Field
                  label="Nombre del concierto"
                  value={draft.name ?? ""}
                  onChangeText={(v) => set("name", v)}
                />
              </View>
              <View style={styles.grow}>
                <Field
                  label="Artista"
                  value={draft.artist ?? ""}
                  onChangeText={(v) => set("artist", v)}
                />
              </View>
            </View>
            <View style={styles.row}>
              {[
                ["genre_id", "Géneros", "/genres"],
                ["venue_id", "Espacio", "/marketplace/venues"],
                ["city_id", "Ciudad", "/cities"],
              ].map(([key, label, path]) => (
                <Select
                  key={key}
                  label={label}
                  path={path}
                  values={draft[key] ? [draft[key]] : []}
                  onChange={(v) => set(key, v[0] ?? "")}
                />
              ))}
            </View>
            <View style={styles.formRow}>
              <DateTimeField
                label="Fecha desde"
                mode="date"
                value={draft.date_from ?? ""}
                onChange={(v) => set("date_from", v)}
              />
              <DateTimeField
                label="Fecha hasta"
                mode="date"
                value={draft.date_to ?? ""}
                onChange={(v) => set("date_to", v)}
              />
            </View>
            <View style={styles.formRow}>
              <View style={styles.grow}>
                <Field
                  label="Precio mínimo"
                  keyboardType="decimal-pad"
                  value={draft.min_price ?? ""}
                  onChangeText={(v) => set("min_price", v)}
                />
              </View>
              <View style={styles.grow}>
                <Field
                  label="Precio máximo"
                  keyboardType="decimal-pad"
                  value={draft.max_price ?? ""}
                  onChangeText={(v) => set("max_price", v)}
                />
              </View>
            </View>
            {mode !== "discover" && (
              <View style={styles.row}>
                {["", "DRAFT", "PUBLISHED", "CANCELLED", "FINISHED"].map(
                  (status) => (
                    <Button
                      key={status}
                      title={status ? statusLabel(status) : "Todos"}
                      secondary={draft.status !== status}
                      onPress={() => set("status", status)}
                    />
                  ),
                )}
              </View>
            )}
            <Button title="Aplicar filtros" onPress={() => apply(true)} />
          </View>
        )}
        <Notice message={invalid} error />
      </Card>

      {/* 2. RECOMENDACIONES DE VENTI (SOLO SIN FILTROS ACTIVOS) */}
      {!hasActiveFilters && mode === "discover" && recActive && recs.length > 0 && (
        <View style={{ gap: 12, marginTop: 12, marginBottom: 8 }}>
          <SectionHeader
            title="Recomendados para vos"
            subtitle="Sugerencias personalizadas de Venti basadas en tus entradas adquiridas."
          />
          <BentoGrid>
            {recs.map((item, index) => (
              <ConcertCard
                key={`rec-${item.concert.id}`}
                concert={item.concert}
                reason={item.reason}
                featured={index === 0 && recs.length > 1}
              />
            ))}
          </BentoGrid>
        </View>
      )}

      {!hasActiveFilters && mode === "discover" && recsOff && (
        <Card variant="featured" style={{ marginTop: 12, marginBottom: 8 }}>
          <View style={styles.between}>
            <View style={{ gap: 2, flex: 1, paddingRight: 8 }}>
              <Copy strong>Recomendaciones personalizadas desactivadas</Copy>
              <Copy muted size="small">
                Podés activarlas en Mi cuenta para recibir sugerencias personalizadas de Venti Discover.
              </Copy>
            </View>
            <Button
              title="Ir a preferencias"
              secondary
              onPress={() => router.push("/profile")}
            />
          </View>
        </Card>
      )}

      {/* 3. RESULTADOS FILTRADOS O CATÁLOGO COMPLETO SEGÚN ESTADO DE FILTROS */}
      {mode === "discover" && (
        <View style={{ marginTop: 12 }}>
          <SectionHeader
            title={hasActiveFilters ? "Resultados de búsqueda" : "Todos los conciertos en cartelera"}
            subtitle={
              hasActiveFilters
                ? "Mostrando únicamente los conciertos que coinciden con los filtros aplicados."
                : "Explorá el catálogo completo y encontrá tu próximo show."
            }
          />
        </View>
      )}
      <ResourceState
        {...resource}
        empty={!resource.loading && visibleConcerts.length === 0}
        emptyMessage={
          hasActiveFilters
            ? "No encontramos conciertos que coincidan con los filtros aplicados."
            : undefined
        }
        retry={() => void resource.reload()}
        skeleton="card"
      />
      <BentoGrid>
        {visibleConcerts.map((concert, index) => (
          <ConcertCard
            key={concert.id}
            concert={concert}
            manage={mode !== "discover"}
            featured={index === 0 && visibleConcerts.length > 1}
          />
        ))}
      </BentoGrid>
      <Pager pagination={resource.result?.pagination} onPage={setPage} />
    </Page>
  );
}
