export const WITHDRAWAL_DAYS = 10;
export const WITHDRAWAL_ANTICIPATION_HOURS = 24;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export const LEGAL_BASIS = 'Ley 24.240 art. 34, CCyC art. 1110 y Disposición 954/2025';

export type WithdrawalCategory =
  | 'LEGAL_WITHDRAWAL'
  | 'EVENT_CANCELLED'
  | 'ALREADY_USED'
  | 'ALREADY_WITHDRAWN'
  | 'EVENT_PASSED'
  | 'TOO_CLOSE_TO_EVENT'
  | 'WINDOW_EXPIRED'
  | 'NOT_ELIGIBLE';

export interface WithdrawalEvaluation {
  eligible: boolean;
  category: WithdrawalCategory;
  reason: string;
  legal_basis: string;
  reference_at: string | null;
  ten_day_deadline_at: string | null;
  anticipation_deadline_at: string | null;
  effective_deadline_at: string | null;
}

export function toValidDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// Determina la fecha límite efectiva del concierto (end_datetime si es válida y posterior a start_datetime;
// útil también para eventos de múltiples días) y evalúa si el show ya finalizó.
export function concertEffectiveEnd(
  startDatetime: Date | string | null | undefined,
  endDatetime?: Date | string | null,
): Date | null {
  const start = toValidDate(startDatetime);
  if (!start) return null;
  const end = toValidDate(endDatetime);
  if (end && end.getTime() > start.getTime()) return end;
  return start;
}

export function isConcertPast(
  concert: {
    status?: string | null;
    start_datetime?: Date | string | null;
    end_datetime?: Date | string | null;
  },
  now = new Date(),
): boolean {
  if (concert.status === 'FINISHED') return true;
  const effectiveEnd = concertEffectiveEnd(concert.start_datetime, concert.end_datetime);
  if (!effectiveEnd) return true;
  return effectiveEnd.getTime() < now.getTime();
}

export function evaluateTicketWithdrawal(input: {
  ticketStatus: string | null | undefined;
  usedAt?: Date | string | null;
  ticketCreatedAt?: Date | string | null;
  purchaseStatus: string | null | undefined;
  purchaseConfirmedAt?: Date | string | null;
  purchaseCreatedAt?: Date | string | null;
  concertStatus: string | null | undefined;
  concertStart?: Date | string | null;
  concertEnd?: Date | string | null;
  alreadyWithdrawn?: boolean;
  now?: Date;
}): WithdrawalEvaluation {
  const now = input.now ?? new Date();
  const confirmed = toValidDate(input.purchaseConfirmedAt);
  const delivered = toValidDate(input.ticketCreatedAt);
  const created = toValidDate(input.purchaseCreatedAt);

  // Plazo de 10 días corridos desde la entrega de la entrada o confirmación del pago (lo que ocurra primero).
  const candidates = [confirmed, delivered].filter((d): d is Date => d !== null);
  const reference = candidates.length
    ? new Date(Math.min(...candidates.map((d) => d.getTime())))
    : created;

  const start = toValidDate(input.concertStart);
  const tenDayDeadline = reference
    ? new Date(reference.getTime() + WITHDRAWAL_DAYS * DAY_MS)
    : null;
  const anticipationDeadline = start
    ? new Date(start.getTime() - WITHDRAWAL_ANTICIPATION_HOURS * HOUR_MS)
    : null;

  const deadlineCandidates = [tenDayDeadline, anticipationDeadline].filter((d): d is Date => d !== null);
  const effectiveDeadline =
    deadlineCandidates.length === 2
      ? new Date(Math.min(deadlineCandidates[0].getTime(), deadlineCandidates[1].getTime()))
      : deadlineCandidates[0] ?? null;

  const base = {
    legal_basis: LEGAL_BASIS,
    reference_at: reference ? reference.toISOString() : null,
    ten_day_deadline_at: tenDayDeadline ? tenDayDeadline.toISOString() : null,
    anticipation_deadline_at: anticipationDeadline ? anticipationDeadline.toISOString() : null,
    effective_deadline_at: effectiveDeadline ? effectiveDeadline.toISOString() : null,
  };

  if (input.concertStatus === 'CANCELLED') {
    return {
      ...base,
      eligible: false,
      category: 'EVENT_CANCELLED',
      reason: 'El evento fue cancelado por la organización/administración. No se aplica el límite de 10 días ni el flujo de arrepentimiento.',
    };
  }

  if (input.ticketStatus === 'USED' || toValidDate(input.usedAt) !== null) {
    return {
      ...base,
      eligible: false,
      category: 'ALREADY_USED',
      reason: 'La entrada ya fue utilizada y no admite arrepentimiento.',
    };
  }

  if (input.alreadyWithdrawn || input.ticketStatus === 'CANCELLED' || input.purchaseStatus === 'CANCELLED') {
    return {
      ...base,
      eligible: false,
      category: 'ALREADY_WITHDRAWN',
      reason: 'Esta entrada ya fue anulada o posee un arrepentimiento procesado.',
    };
  }

  if (input.purchaseStatus !== 'CONFIRMED' || input.ticketStatus !== 'VALID' || input.concertStatus !== 'PUBLISHED') {
    return {
      ...base,
      eligible: false,
      category: 'NOT_ELIGIBLE',
      reason: 'La entrada o compra no se encuentra en estado habilitado para arrepentimiento.',
    };
  }

  if (!start || isConcertPast({ status: input.concertStatus, start_datetime: input.concertStart, end_datetime: input.concertEnd }, now) || start.getTime() <= now.getTime()) {
    return {
      ...base,
      eligible: false,
      category: 'EVENT_PASSED',
      reason: 'El evento ya comenzó o finalizó.',
    };
  }

  if (anticipationDeadline && now.getTime() > anticipationDeadline.getTime()) {
    return {
      ...base,
      eligible: false,
      category: 'TOO_CLOSE_TO_EVENT',
      reason: 'El botón de arrepentimiento solo puede utilizarse hasta 24 horas antes del inicio del evento.',
    };
  }

  if (!tenDayDeadline || now.getTime() > tenDayDeadline.getTime()) {
    return {
      ...base,
      eligible: false,
      category: 'WINDOW_EXPIRED',
      reason: 'Venció el plazo legal de 10 días corridos desde la confirmación de la compra o entrega de la entrada.',
    };
  }

  return {
    ...base,
    eligible: true,
    category: 'LEGAL_WITHDRAWAL',
    reason: 'Podés ejercer tu derecho de arrepentimiento dentro del plazo legal vigente.',
  };
}

