import type { Concert } from "../../types/api";

/**
 * Determina el instante efectivo de cierre en milisegundos UTC de un concierto.
 * Si `end_datetime` es válida y posterior a `start_datetime`, extiende la vigencia hasta su fin;
 * de lo contrario utiliza `start_datetime`.
 */
export function concertEffectiveEndMs(concert: Pick<Concert, "start_datetime" | "end_datetime">): number {
  const startMs = Date.parse(concert.start_datetime);
  if (Number.isNaN(startMs)) return Number.NEGATIVE_INFINITY;
  if (concert.end_datetime) {
    const endMs = Date.parse(concert.end_datetime);
    if (!Number.isNaN(endMs) && endMs > startMs) {
      return endMs;
    }
  }
  return startMs;
}

/**
 * Indica si un concierto publicado sigue vigente para mostrarse en la cartelera pública
 * respecto del reloj del servidor (`nowMs`). Evita que datos en caché SWR muestren shows vencidos.
 */
export function isConcertAvailableInCatalog(
  concert: Pick<Concert, "status" | "start_datetime" | "end_datetime">,
  nowMs: number,
): boolean {
  if (concert.status !== "PUBLISHED") return false;
  return concertEffectiveEndMs(concert) > nowMs;
}

