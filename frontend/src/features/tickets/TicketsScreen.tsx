import { useEffect, useState } from "react";
import { Platform, Share, Text, View } from "react-native";
import * as Linking from "expo-linking";
import { router, useLocalSearchParams } from "expo-router";
import QRCode from "react-native-qrcode-svg";
import { useResource } from "../../hooks/useResource";
import { api } from "../../services/api";
import type { Ticket } from "../../types/api";
import {
  ActionFeedback,
  BentoGrid,
  Button,
  Card,
  ConfirmModal,
  Copy,
  Notice,
  Page,
  Pager,
  ResourceState,
  SectionHeader,
  colors,
  dateLabel,
  money,
  radius,
  statusLabel,
  styles,
  useAction,
  useBento,
} from "../../components/ui";
import { subscribeTicketUpdates } from "./ticketEvents";
import { WithdrawalPolicyBanner } from "./WithdrawalNotice";

// Construye la URL pública/interna directa a una entrada específica para compartirla.
export function ticketShareUrl(ticketId: string): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    return `${window.location.origin}/tickets/${ticketId}`;
  }
  return Linking.createURL(`/tickets/${ticketId}`);
}

// Comparte el enlace directo a la entrada usando Share nativo o Web Share / portapapeles en web.
async function shareTicketLink(ticket: Ticket, onShared: (msg: string) => void) {
  const url = ticketShareUrl(ticket.id);
  const summary = `${ticket.concert_name} (${ticket.ticket_type_name})`;
  if (Platform.OS !== "web") {
    await Share.share({
      title: ticket.concert_name,
      message: `${summary}\n${url}`,
      url,
    });
    return;
  }
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title: ticket.concert_name, text: summary, url });
      onShared(`Enlace compartido: ${url}`);
      return;
    } catch (err) {
      // Si la persona canceló el selector nativo del navegador, no copiamos ni mostramos error.
      if (err instanceof Error && err.name === "AbortError") return;
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    onShared(`Enlace de entrada copiado: ${url}`);
    return;
  }
  onShared(`Enlace de tu entrada: ${url}`);
}

function isTicketPastEvent(ticket: Ticket): boolean {
  if (typeof ticket.is_past === "boolean") return ticket.is_past;
  if (ticket.concert_status === "FINISHED") return true;
  const start = Date.parse(ticket.start_datetime);
  if (Number.isNaN(start)) return true;
  const end = ticket.end_datetime ? Date.parse(ticket.end_datetime) : NaN;
  const effectiveEnd = !Number.isNaN(end) && end > start ? end : start;
  return effectiveEnd < Date.now();
}

function isTicketUsable(ticket: Ticket): boolean {
  if (typeof ticket.is_usable === "boolean") return ticket.is_usable;
  return (
    ticket.status === "VALID" &&
    ticket.concert_status === "PUBLISHED" &&
    (ticket.purchase_status ? ticket.purchase_status === "CONFIRMED" : true) &&
    !isTicketPastEvent(ticket)
  );
}

function badgeDescriptor(ticket: Ticket, past: boolean): { label: string; tone: "success" | "warning" | "danger" | "muted" } {
  if (ticket.concert_status === "CANCELLED") {
    return { label: "EVENTO CANCELADO", tone: "danger" };
  }
  if (ticket.cancellation_info?.mode === "LEGAL_WITHDRAWAL") {
    return { label: "ARREPENTIMIENTO APLICADO", tone: "danger" };
  }
  if (ticket.status === "CANCELLED") {
    return { label: "ENTRADA ANULADA", tone: "danger" };
  }
  if (ticket.status === "USED") {
    return { label: "ENTRADA UTILIZADA", tone: "muted" };
  }
  if (past || ticket.concert_status === "FINISHED") {
    return { label: "EVENTO FINALIZADO", tone: "muted" };
  }
  if (ticket.status === "VALID" && ticket.concert_status === "PUBLISHED") {
    return { label: "PASE HABILITADO", tone: "success" };
  }
  return { label: statusLabel(ticket.status).toUpperCase(), tone: "muted" };
}

function disabledExplanation(ticket: Ticket, past: boolean): string {
  if (ticket.concert_status === "CANCELLED") {
    return "Este evento fue cancelado por la organización o administración. El QR quedó deshabilitado y no aplica el límite de 10 días del arrepentimiento.";
  }
  if (ticket.cancellation_info?.mode === "LEGAL_WITHDRAWAL") {
    return `Arrepentimiento procesado (${dateLabel(ticket.cancellation_info.requested_at)}). El código QR fue anulado definitivamente.`;
  }
  if (ticket.status === "CANCELLED") {
    return "Esta entrada fue anulada y no habilita el ingreso.";
  }
  if (ticket.status === "USED") {
    return ticket.used_at
      ? `Entrada validada en puerta el ${dateLabel(ticket.used_at)}.`
      : "Esta entrada ya fue utilizada para ingresar.";
  }
  if (past || ticket.concert_status === "FINISHED") {
    return "El evento ya finalizó. Esta entrada histórica permanece registrada solo para consulta y no puede validarse.";
  }
  return "Esta entrada no está habilitada para ingresar.";
}

// Tarjeta reutilizable de pase digital con estado explícito, QR activo (solo si corresponde), historial y arrepentimiento.
function TicketPassCard({
  ticket,
  width,
  mobile,
  onShare,
  onOpen,
  onWithdraw,
  onEventCancelRefund,
  busy,
}: {
  ticket: Ticket;
  width: number;
  mobile: boolean;
  onShare(): void;
  onOpen?: () => void;
  onWithdraw?: () => void;
  onEventCancelRefund?: () => void;
  busy?: boolean;
}) {
  const past = isTicketPastEvent(ticket);
  const usable = isTicketUsable(ticket);
  const badge = badgeDescriptor(ticket, past);
  const canWithdraw = Boolean(ticket.withdrawal?.eligible && !past && onWithdraw);
  const canClaimCancelledEventRefund =
    ticket.concert_status === "CANCELLED" &&
    ticket.purchase_status === "CONFIRMED" &&
    Boolean(onEventCancelRefund);

  const badgeColors =
    badge.tone === "success"
      ? { bg: colors.successSoft, border: colors.successBorder, text: colors.successText, dot: colors.success }
      : badge.tone === "danger"
        ? { bg: colors.dangerSoft, border: colors.dangerBorder, text: colors.dangerText, dot: colors.danger }
        : { bg: colors.surfaceAlt, border: colors.borderStrong, text: colors.muted, dot: colors.borderStrong };

  return (
    <Card variant={usable ? "featured" : "default"}>
      <View
        style={{
          flexDirection: mobile ? "column" : "row",
          justifyContent: "space-between",
          alignItems: mobile ? "stretch" : "center",
          gap: 18,
        }}
      >
        {/* Información principal del concierto, compra y estado del pase */}
        <View style={{ flex: 1, gap: 8, minWidth: 0 }}>
          <View style={styles.between}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: radius.pill,
                backgroundColor: badgeColors.bg,
                borderWidth: 1,
                borderColor: badgeColors.border,
              }}
            >
              <View
                aria-hidden
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: radius.pill,
                  backgroundColor: badgeColors.dot,
                }}
              />
              <Copy size="label" color={badgeColors.text}>
                {badge.label}
              </Copy>
            </View>
            {ticket.is_rescheduled && ticket.concert_status !== "CANCELLED" ? (
              <View style={styles.badge}>
                <Copy size="label" color={colors.accentText}>SHOW REPROGRAMADO</Copy>
              </View>
            ) : null}
          </View>

          <Text style={styles.heading}>{ticket.concert_name}</Text>
          <Copy muted>
            {dateLabel(ticket.start_datetime)}
            {ticket.end_datetime ? ` → ${dateLabel(ticket.end_datetime)}` : ""}
            {ticket.venue_name ? ` · ${ticket.venue_name}` : ""}
          </Copy>
          {ticket.venue_address ? <Copy muted>{ticket.venue_address}</Copy> : null}

          <View
            style={{
              marginTop: 2,
              paddingVertical: 8,
              paddingHorizontal: 12,
              borderRadius: radius.sm,
              backgroundColor: colors.surfaceAlt,
              borderWidth: 1,
              borderColor: colors.border,
              gap: 3,
            }}
          >
            <Copy strong>
              {ticket.ticket_type_name} · {statusLabel(ticket.status)}
              {ticket.unit_price != null ? ` · ${money(ticket.unit_price)}` : ""}
            </Copy>
            {(ticket.purchase_public_code || ticket.purchase_confirmed_at || ticket.purchase_created_at) ? (
              <Copy muted size="small">
                {ticket.purchase_public_code ? `Compra ${ticket.purchase_public_code}` : "Compra registrada"}
                {(ticket.purchase_confirmed_at ?? ticket.purchase_created_at)
                  ? ` · Emitida el ${dateLabel(ticket.purchase_confirmed_at ?? ticket.purchase_created_at)}`
                  : ""}
              </Copy>
            ) : null}
            {ticket.cancellation_info ? (
              <Copy muted size="small">
                {ticket.cancellation_info.reason ?? "Entrada anulada"}
                {ticket.cancellation_info.refund_status === "SIMULATED_REFUNDED"
                  ? " · Reembolso simulado registrado"
                  : ticket.cancellation_info.refund_status === "SIMULATED_PARTIAL_RECORDED"
                    ? ` · Devolución parcial simulada (${ticket.cancellation_info.refund_amount ? money(ticket.cancellation_info.refund_amount) : "registrada"})`
                    : ""}
              </Copy>
            ) : null}
          </View>

          {!past && ticket.status === "VALID" && ticket.concert_status === "PUBLISHED" && ticket.withdrawal && (
            <Copy muted size="small">
              {ticket.withdrawal.eligible && ticket.withdrawal.effective_deadline_at
                ? `Arrepentimiento disponible hasta ${dateLabel(ticket.withdrawal.effective_deadline_at)} (10 días corridos y hasta 24 h antes del show).`
                : ticket.withdrawal.reason}
            </Copy>
          )}

          {/* Acciones sobre la entrada */}
          <View style={[styles.row, { paddingTop: 4 }]}>
            {usable && (
              <Button
                title="Compartir entrada"
                secondary
                disabled={busy}
                onPress={onShare}
              />
            )}
            {onOpen && (
              <Button
                title="Ver detalle"
                secondary
                onPress={onOpen}
              />
            )}
            {canWithdraw && onWithdraw && (
              <Button
                title="Solicitar arrepentimiento"
                danger
                secondary
                disabled={busy}
                onPress={onWithdraw}
              />
            )}
            {canClaimCancelledEventRefund && onEventCancelRefund && (
              <Button
                title="Gestionar devolución por evento cancelado"
                danger
                secondary
                disabled={busy}
                onPress={onEventCancelRefund}
              />
            )}
          </View>
        </View>

        {/* Solo renderiza el QR si la entrada es VALID, compra CONFIRMED, concierto PUBLISHED y el evento aún no finalizó */}
        {usable ? (
          <View
            accessibilityLabel={`QR de entrada para ${ticket.concert_name} (${ticket.ticket_type_name})`}
            style={{
              backgroundColor: "#fff",
              padding: 18,
              alignSelf: "center",
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <QRCode
              value={ticket.qr_token}
              size={Math.min(180, Math.max(120, width - 148))}
              quietZone={12}
            />
          </View>
        ) : (
          <View
            style={{
              maxWidth: mobile ? "100%" : 220,
              padding: 14,
              borderRadius: radius.md,
              backgroundColor: colors.surfaceAlt,
              borderWidth: 1,
              borderColor: ticket.concert_status === "CANCELLED" ? colors.dangerBorder : colors.border,
            }}
          >
            <Copy muted size="small">
              {disabledExplanation(ticket, past)}
            </Copy>
          </View>
        )}
      </View>
    </Card>
  );
}

// Modal de confirmación explícita del Botón de Arrepentimiento (Ley 24.240 / CCyC art. 1110 / Disp. 954/2025).
function WithdrawalConfirmModal({
  ticket,
  busy,
  onConfirm,
  onClose,
}: {
  ticket: Ticket | null;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  if (!ticket) return null;
  const deadline = ticket.withdrawal?.effective_deadline_at;
  return (
    <ConfirmModal
      visible={Boolean(ticket)}
      title="Confirmar solicitud de arrepentimiento"
      subtitle="Ley 24.240 art. 34 · CCyC art. 1110 · Disposición 954/2025"
      confirmLabel="Confirmar arrepentimiento"
      cancelLabel="Conservar entrada"
      danger
      busy={busy}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      <Card variant="subtle" style={{ padding: 12, gap: 4 }}>
        <Copy strong>{ticket.concert_name}</Copy>
        <Copy muted size="small">
          Entrada #{ticket.id} · {ticket.ticket_type_name}
          {ticket.unit_price != null ? ` (${money(ticket.unit_price)})` : ""}
        </Copy>
        <Copy muted size="small">Fecha del show: {dateLabel(ticket.start_datetime)}</Copy>
        {deadline ? (
          <Copy muted size="small">Plazo límite aplicable: {dateLabel(deadline)}</Copy>
        ) : null}
      </Card>
      <Copy>
        Al confirmar el arrepentimiento:
      </Copy>
      <Copy muted size="small">
        • Esta entrada y su código QR se anularán de inmediato y no podrán validarse en el ingreso.
      </Copy>
      <Copy muted size="small">
        • Se liberará la disponibilidad de esta entrada.
      </Copy>
      <Copy muted size="small">
        • La devolución quedará registrada bajo la modalidad de pagos simulados de Venti para su seguimiento (si es la última entrada activa de la compra, la orden pasa a reembolsada).
      </Copy>
    </ConfirmModal>
  );
}

// Pantalla de pases digitales: separa Próximas entradas (cronológicas) e Historial de eventos pasados.
export default function TicketsScreen() {
  const { width, mobile } = useBento();
  const [upcomingPage, setUpcomingPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [withdrawTarget, setWithdrawTarget] = useState<Ticket | null>(null);
  const [refundNotice, setRefundNotice] = useState("");

  const upcoming = useResource<Ticket[]>(`/tickets?section=upcoming&page=${upcomingPage}&limit=20`);
  const history = useResource<Ticket[]>(`/tickets?section=history&page=${historyPage}&limit=20`);

  const reloadUpcoming = upcoming.reload;
  const reloadHistory = history.reload;
  const action = useAction();

  // Escuchar evento directo de validación en tiempo real (mismo cliente/sesión).
  useEffect(() => {
    return subscribeTicketUpdates(() => {
      void reloadUpcoming({ silent: true });
      void reloadHistory({ silent: true });
    });
  }, [reloadUpcoming, reloadHistory]);

  const confirmWithdraw = () => {
    if (!withdrawTarget) return;
    const target = withdrawTarget;
    void action.run(async () => {
      const { data } = await api.request<Ticket>(`/tickets/${target.id}/withdraw`, {
        method: "POST",
        body: {},
      });
      setWithdrawTarget(null);
      setRefundNotice(
        data.notice ??
          "Arrepentimiento procesado. La entrada y su código QR fueron anulados.",
      );
      action.setMessage(`Arrepentimiento procesado para la entrada #${target.id}.`);
      await Promise.all([reloadUpcoming({ silent: true }), reloadHistory({ silent: true })]);
    });
  };

  const handleCancelledEventRefund = (ticket: Ticket) => {
    if (!ticket.purchase_id) return;
    void action.run(async () => {
      await api.request(`/purchases/${ticket.purchase_id}/cancel`, {
        method: "POST",
        body: {},
      });
      setRefundNotice(
        "Se procesó la cancelación por evento cancelado y se registró el reembolso simulado de la orden.",
      );
      action.setMessage("Devolución por evento cancelado registrada.");
      await Promise.all([reloadUpcoming({ silent: true }), reloadHistory({ silent: true })]);
    });
  };

  const upcomingList = upcoming.result?.data ?? [];
  const historyList = history.result?.data ?? [];

  return (
    <Page
      eyebrow="VENTI · PASES DIGITALES"
      title="Tus entradas"
      subtitle="Consultá tus próximos conciertos ordenados del más cercano al más lejano y tu historial."
      actions={
        <Button
          title="Actualizar entradas"
          secondary
          onPress={() => {
            void upcoming.reload();
            void history.reload();
          }}
        />
      }
    >
      <WithdrawalPolicyBanner compact />
      <ActionFeedback action={action} />
      <Notice message={refundNotice} tone="info" />

      {/* SECCIÓN 1: PRÓXIMAS ENTRADAS (ORDEN CRONOLÓGICO PRÓXIMA -> LEJANA) */}
      <SectionHeader
        title="Próximas entradas"
        subtitle="Ordenadas cronológicamente desde el evento más próximo hasta el más lejano."
      />
      <ResourceState
        {...upcoming}
        empty={!upcoming.loading && upcomingList.length === 0}
        retry={() => void upcoming.reload()}
      />
      {!upcoming.loading && !upcoming.error && upcomingList.length === 0 ? (
        <Card variant="subtle">
          <Copy muted>No tenés entradas para próximos eventos.</Copy>
        </Card>
      ) : null}
      <BentoGrid>
        {upcomingList.map((ticket) => (
          <View
            key={ticket.id}
            style={{
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              flexBasis: mobile ? "auto" : 520,
              width: mobile ? "100%" : undefined,
              maxWidth: "100%",
            }}
          >
            <TicketPassCard
              ticket={ticket}
              width={width}
              mobile={mobile}
              busy={action.busy}
              onShare={() =>
                void action.run(() =>
                  shareTicketLink(ticket, action.setMessage),
                )
              }
              onOpen={() => router.push(`/tickets/${ticket.id}`)}
              onWithdraw={() => setWithdrawTarget(ticket)}
              onEventCancelRefund={() => handleCancelledEventRefund(ticket)}
            />
          </View>
        ))}
      </BentoGrid>
      <Pager pagination={upcoming.result?.pagination} onPage={setUpcomingPage} />

      {/* SECCIÓN 2: HISTORIAL DE ENTRADAS PASADAS */}
      <SectionHeader
        title="Historial"
        subtitle="Entradas de eventos ya finalizados conservadas como registro histórico (sin ingreso habilitado)."
      />
      <ResourceState
        {...history}
        empty={!history.loading && historyList.length === 0}
        retry={() => void history.reload()}
      />
      {!history.loading && !history.error && historyList.length === 0 ? (
        <Card variant="subtle">
          <Copy muted>Todavía no tenés entradas en tu historial de eventos pasados.</Copy>
        </Card>
      ) : null}
      <BentoGrid>
        {historyList.map((ticket) => (
          <View
            key={ticket.id}
            style={{
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              flexBasis: mobile ? "auto" : 520,
              width: mobile ? "100%" : undefined,
              maxWidth: "100%",
            }}
          >
            <TicketPassCard
              ticket={ticket}
              width={width}
              mobile={mobile}
              busy={action.busy}
              onShare={() =>
                void action.run(() =>
                  shareTicketLink(ticket, action.setMessage),
                )
              }
              onOpen={() => router.push(`/tickets/${ticket.id}`)}
            />
          </View>
        ))}
      </BentoGrid>
      <Pager pagination={history.result?.pagination} onPage={setHistoryPage} />

      <WithdrawalConfirmModal
        ticket={withdrawTarget}
        busy={action.busy}
        onConfirm={confirmWithdraw}
        onClose={() => setWithdrawTarget(null)}
      />
    </Page>
  );
}

// Vista de detalle de una entrada puntual (accesible desde el enlace compartido /tickets/:id).
// Nota: la navegación de retorno se delega exclusivamente al botón flotante global del Shell para evitar duplicación.
export function TicketDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { width, mobile } = useBento();
  const resource = useResource<Ticket>(id ? `/tickets/${id}` : null);
  const action = useAction();
  const [withdrawTarget, setWithdrawTarget] = useState<Ticket | null>(null);
  const [notice, setNotice] = useState("");
  const ticket = resource.result?.data;

  const confirmWithdraw = () => {
    if (!withdrawTarget) return;
    void action.run(async () => {
      const { data } = await api.request<Ticket>(`/tickets/${withdrawTarget.id}/withdraw`, {
        method: "POST",
        body: {},
      });
      setWithdrawTarget(null);
      setNotice(
        data.notice ??
          "Arrepentimiento procesado. La entrada y su código QR fueron anulados.",
      );
      action.setMessage("Arrepentimiento procesado correctamente.");
      await resource.reload({ silent: true });
    });
  };

  const handleCancelledEventRefund = (target: Ticket) => {
    if (!target.purchase_id) return;
    void action.run(async () => {
      await api.request(`/purchases/${target.purchase_id}/cancel`, {
        method: "POST",
        body: {},
      });
      setNotice("Se registró la devolución simulada correspondiente al evento cancelado.");
      action.setMessage("Devolución por evento cancelado registrada.");
      await resource.reload({ silent: true });
    });
  };

  return (
    <Page
      eyebrow="VENTI · PASE DIGITAL"
      title={ticket?.concert_name ?? "Detalle de entrada"}
      subtitle={ticket ? `${ticket.ticket_type_name} · ${statusLabel(ticket.status)}` : undefined}
    >
      <ActionFeedback action={action} />
      <Notice message={notice} tone="info" />
      <ResourceState {...resource} retry={() => void resource.reload()} />
      {ticket && (
        <TicketPassCard
          ticket={ticket}
          width={width}
          mobile={mobile}
          busy={action.busy}
          onShare={() =>
            void action.run(() =>
              shareTicketLink(ticket, action.setMessage),
            )
          }
          onWithdraw={() => setWithdrawTarget(ticket)}
          onEventCancelRefund={() => handleCancelledEventRefund(ticket)}
        />
      )}
      <WithdrawalConfirmModal
        ticket={withdrawTarget}
        busy={action.busy}
        onConfirm={confirmWithdraw}
        onClose={() => setWithdrawTarget(null)}
      />
    </Page>
  );
}
