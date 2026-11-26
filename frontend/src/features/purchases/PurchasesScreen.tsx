import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useResource } from "../../hooks/useResource";
import { api } from "../../services/api";
import type { Purchase } from "../../types/api";
import { ActivityIndicator, Text, View } from "react-native";
import {
  formatCardCvv,
  formatCardExpiry,
  formatCardNumber,
  validateSimulatedCard,
} from "../concerts/purchaseAttempt";
import { WithdrawalPolicyBanner } from "../tickets/WithdrawalNotice";
import {
  ActionFeedback,
  BentoGrid,
  Button,
  Card,
  ConfirmModal,
  Copy,
  Field,
  HoldIndicator,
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
  useHoldSync,
} from "../../components/ui";

// Etiqueta breve para compras ya reembolsadas.
const refundLabel = (purchase: Purchase) =>
  purchase.refund_status === "REFUNDED" ? " · Reembolsada" : "";

// Pantalla de historial de compras del usuario (pendientes, confirmadas y reembolsadas).
export default function PurchasesScreen() {
  // Página actual del listado de órdenes.
  const [page, setPage] = useState(1);
  const { mobile } = useBento();
  // Consulta órdenes propias al backend.
  const resource = useResource<Purchase[]>(`/purchases/me?page=${page}`);
  // Activa sincronización periódica mientras exista alguna reserva PENDING.
  const hasPending = Boolean(resource.result?.data.some((p) => p.status === "PENDING"));
  useHoldSync(hasPending, () => void resource.reload());
  return (
    <Page
      eyebrow="VENTI · ÓRDENES Y ENTRADAS"
      title="Mis compras"
      subtitle="Historial de compras de entradas, estado de emisión y reembolsos."
    >
      <ResourceState
        {...resource}
        empty={!resource.result?.data.length}
        retry={() => void resource.reload()}
        skeleton="list"
      />
      <BentoGrid>
        {resource.result?.data.map((purchase) => (
          <View
            key={purchase.id}
            style={{
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              flexBasis: mobile ? "auto" : 360,
              width: mobile ? "100%" : undefined,
              maxWidth: "100%",
            }}
          >
            <Card style={{ flexGrow: 1, justifyContent: "space-between" }}>
              <View style={{ gap: 6 }}>
                <Copy strong>
                  {purchase.concert_name ?? "Compra de entradas"}
                </Copy>
                {purchase.artist_name || purchase.venue_name ? (
                  <Copy muted>
                    {[purchase.artist_name, purchase.venue_name].filter(Boolean).join(" · ")}
                  </Copy>
                ) : null}
                <Copy muted>
                  Estado: {statusLabel(purchase.status)}
                  {refundLabel(purchase)}
                  {purchase.public_code ? ` · Ref. ${purchase.public_code}` : ""}
                </Copy>
                <Copy muted>
                  {dateLabel(purchase.created_at)} · {money(purchase.total)}
                </Copy>
                {purchase.promotion_code || purchase.promocion ? (
                  <Copy muted>Cupón: {purchase.promotion_code ?? purchase.promocion}</Copy>
                ) : null}
                {purchase.status === "PENDING" && purchase.expires_at && (
                  <HoldIndicator
                    expiresAt={purchase.expires_at}
                    active={purchase.status === "PENDING"}
                    onExpire={() => void resource.reload()}
                  />
                )}
              </View>
              <Button
                title="Ver detalle de compra"
                secondary
                onPress={() => router.push(`/purchases/${purchase.id}`)}
              />
            </Card>
          </View>
        ))}
      </BentoGrid>
      <Pager pagination={resource.result?.pagination} onPage={setPage} />
    </Page>
  );
}

export function PurchaseDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { mobile } = useBento();
  const resource = useResource<Purchase>(`/purchases/${id}`);
  const action = useAction();
  const [cancel, setCancel] = useState(false);
  const [notice, setNotice] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvv, setCvv] = useState("");
  const purchase = resource.result?.data;
  useHoldSync(purchase?.status === "PENDING", () => void resource.reload());

  const totalTickets =
    purchase?.items?.reduce((sum, item) => sum + Number(item.quantity || 0), 0) ?? 0;

  const payPending = () =>
    action.run(async () => {
      const cardError = validateSimulatedCard({ cardNumber, expiry, cvv });
      if (cardError) {
        throw new Error(cardError);
      }

      // Simulación académica del procesamiento de pago (~1 segundo) sin enviar datos sensibles.
      await new Promise((resolve) => setTimeout(resolve, 950));

      try {
        const { data } = await api.request<Purchase & { notice?: string }>(
          `/purchases/${id}/confirm`,
          {
            method: "POST",
            body: { outcome: "APPROVED" },
          },
        );
        setCardNumber("");
        setExpiry("");
        setCvv("");
        setCancel(false);
        setNotice(data.notice ?? "");
      } catch (err) {
        await resource.reload({ silent: true });
        throw err;
      }
      action.setMessage("¡Compra realizada con éxito! Tus entradas y códigos QR ya están disponibles.");
    });

  const cancelPurchase = () =>
    action.run(async () => {
      try {
        const { data } = await api.request<Purchase & { notice?: string }>(
          `/purchases/${id}/cancel`,
          {
            method: "POST",
            body: {},
          },
        );
        setCancel(false);
        setNotice(data.notice ?? "");
      } catch (err) {
        await resource.reload({ silent: true });
        throw err;
      }
      action.setMessage("Compra cancelada.");
    });

  return (
    <Page
      eyebrow="VENTI · DETALLE DE COMPRA"
      title={purchase?.concert_name ?? "Detalle de compra"}
      subtitle={
        purchase?.public_code
          ? `Referencia de operación ${purchase.public_code}`
          : "Resumen de entradas y comprobante digital"
      }
    >
      <ResourceState {...resource} retry={() => void resource.reload()} />
      {purchase && (
        <BentoGrid style={{ alignItems: "flex-start" }}>
          <View
            style={{
              flexGrow: 2,
              flexShrink: 1,
              minWidth: 0,
              flexBasis: mobile ? "auto" : 500,
              width: mobile ? "100%" : undefined,
              maxWidth: "100%",
              gap: 14,
            }}
          >
            <Card variant="featured">
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <Text style={[styles.label, { color: colors.accent }]}>ESTADO DE LA COMPRA</Text>
                <Copy strong>{statusLabel(purchase.status)}</Copy>
              </View>

              {purchase.status === "CONFIRMED" && (
                <View
                  style={{
                    gap: 6,
                    padding: 14,
                    borderRadius: radius.md,
                    backgroundColor: colors.primarySoft,
                    borderWidth: 1,
                    borderColor: colors.primary,
                  }}
                >
                  <Copy strong>¡Compra realizada con éxito!</Copy>
                  <Copy>Concierto: {purchase.concert_name ?? "Show en vivo"}</Copy>
                  <Copy>Cantidad de entradas: {totalTickets}</Copy>
                  {purchase.promocion ? (
                    <Copy muted>Promoción: {purchase.promocion}</Copy>
                  ) : null}
                  <Copy strong>Monto total: {money(purchase.total)}</Copy>
                  <Copy muted>Fecha de operación: {dateLabel(purchase.created_at)}</Copy>
                </View>
              )}

              <View style={{ gap: 8, paddingVertical: 8, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border }}>
                {purchase.concert_name ? (
                  <Copy strong>Concierto: {purchase.concert_name}</Copy>
                ) : null}
                {purchase.venue_name ? (
                  <Copy muted>Espacio: {purchase.venue_name}</Copy>
                ) : null}
                {purchase.start_datetime ? (
                  <Copy muted>Fecha del show: {dateLabel(purchase.start_datetime)}</Copy>
                ) : null}
                <Copy muted>Cantidad total de entradas: {totalTickets}</Copy>
                {purchase.items?.map((item) => (
                  <Copy key={item.id}>
                    {item.quantity} × {item.ticket_type_name} · {money(item.unit_price)}
                  </Copy>
                ))}
              </View>

              {purchase.discount && Number(purchase.discount) > 0 ? (
                <View style={{ gap: 2, marginVertical: 4 }}>
                  <Copy muted>Subtotal entradas: {money(purchase.subtotal ?? purchase.total)}</Copy>
                  <Copy color={colors.accent}>
                    Descuento cupón{(purchase.promotion_code ?? purchase.promocion) ? ` (${purchase.promotion_code ?? purchase.promocion})` : ""}: -{money(purchase.discount)}
                  </Copy>
                </View>
              ) : null}
              <Text style={[styles.heading, { color: colors.accent }]}>Total: {money(purchase.total)}</Text>
              {purchase.expires_at && purchase.status === "PENDING" && (
                <HoldIndicator
                  expiresAt={purchase.expires_at}
                  active={purchase.status === "PENDING"}
                  onExpire={() => void resource.reload()}
                />
              )}

              {purchase.status === "PENDING" && (
                <View
                  style={{
                    gap: 12,
                    paddingTop: 8,
                    borderTopWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <SectionHeader
                    title="Pago con tarjeta"
                    subtitle="Completá los datos de tu tarjeta para confirmar la compra y generar tus códigos QR."
                  />
                  <Field
                    label="Número de tarjeta"
                    keyboardType="number-pad"
                    placeholder="4509 1234 5678 9010"
                    value={cardNumber}
                    onChangeText={(v) => setCardNumber(formatCardNumber(v))}
                  />
                  <View style={styles.formRow}>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
                      <Field
                        label="Fecha de vencimiento (MM/AA)"
                        keyboardType="number-pad"
                        placeholder="08/28"
                        value={expiry}
                        onChangeText={(v) => setExpiry(formatCardExpiry(v))}
                      />
                    </View>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0 }}>
                      <Field
                        label="Código de seguridad (CVV)"
                        keyboardType="number-pad"
                        placeholder="123"
                        secureTextEntry
                        value={cvv}
                        onChangeText={(v) => setCvv(formatCardCvv(v))}
                      />
                    </View>
                  </View>
                  {action.busy && (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <ActivityIndicator color={colors.accent} size="small" />
                      <Copy muted>Procesando pago y emitiendo tus entradas...</Copy>
                    </View>
                  )}
                  <WithdrawalPolicyBanner compact />
                  <View style={styles.row}>
                    <Button
                      title={action.busy ? "Procesando pago..." : "Pagar"}
                      disabled={action.busy}
                      onPress={() => void payPending()}
                    />
                  </View>
                </View>
              )}

              <ActionFeedback action={action} />
              <Notice message={notice} />

              {purchase.concert_status === "CANCELLED" && (
                <Notice
                  tone="warning"
                  message="Evento cancelado por el organizador o la administración. No rige el límite de 10 días del arrepentimiento."
                />
              )}
              {purchase.is_rescheduled && purchase.concert_status !== "CANCELLED" && (
                <Notice
                  tone="info"
                  message="Este evento fue reprogramado. Revisá la nueva fecha del show antes de asistir o cancelar."
                />
              )}

              {purchase.status === "CONFIRMED" && (
                <Button
                  title="Ver mis entradas y códigos QR"
                  onPress={() => router.push("/tickets")}
                />
              )}
              {purchase.status === "PENDING" && (
                <Button
                  title="Cancelar reserva pendiente"
                  danger
                  secondary
                  disabled={action.busy}
                  onPress={() => setCancel(true)}
                />
              )}
              {purchase.status === "CONFIRMED" && !purchase.is_past && (
                <>
                  {purchase.concert_status === "CANCELLED" ? (
                    <Button
                      title="Solicitar devolución por evento cancelado"
                      danger
                      secondary
                      disabled={action.busy}
                      onPress={() => setCancel(true)}
                    />
                  ) : purchase.withdrawal?.eligible ? (
                    <Button
                      title="Solicitar arrepentimiento de toda la compra"
                      danger
                      secondary
                      disabled={action.busy}
                      onPress={() => setCancel(true)}
                    />
                  ) : (
                    <>
                      <Copy muted size="small">
                        {purchase.withdrawal?.reason ?? "Fuera del plazo legal de arrepentimiento (10 días corridos y hasta 24 h antes del evento)."}
                      </Copy>
                      <Button
                        title="Cancelar compra voluntariamente"
                        danger
                        secondary
                        disabled={action.busy}
                        onPress={() => setCancel(true)}
                      />
                    </>
                  )}
                </>
              )}
              <ConfirmModal
                visible={cancel}
                title={
                  purchase.status === "PENDING"
                    ? "Cancelar reserva pendiente"
                    : purchase.concert_status === "CANCELLED"
                      ? "Devolución por evento cancelado"
                      : purchase.withdrawal?.eligible
                        ? "Confirmar arrepentimiento de compra"
                        : "Confirmar cancelación de compra"
                }
                subtitle={purchase.concert_name ?? undefined}
                confirmLabel={
                  purchase.withdrawal?.eligible && purchase.concert_status !== "CANCELLED"
                    ? "Confirmar arrepentimiento"
                    : "Sí, confirmar cancelación"
                }
                cancelLabel="Volver"
                danger
                busy={action.busy}
                onConfirm={() => void cancelPurchase()}
                onClose={() => setCancel(false)}
              >
                <Copy>
                  {purchase.status === "PENDING"
                    ? "Se liberarán las entradas reservadas temporalmente."
                    : purchase.concert_status === "CANCELLED"
                      ? "El evento fue cancelado por la organización/administración. Se anularán todas las entradas de la orden y el pago simulado quedará marcado como reembolsado."
                      : purchase.withdrawal?.eligible
                        ? `Estás ejerciendo el derecho de arrepentimiento (Ley 24.240 art. 34 / CCyC art. 1110 / Disp. 954/2025${purchase.withdrawal.effective_deadline_at ? ` · plazo vigente hasta ${dateLabel(purchase.withdrawal.effective_deadline_at)}` : ""}). Se anularán las entradas y sus códigos QR de esta compra y el pago simulado quedará registrado como reembolsado.`
                        : "Esta compra ya se encuentra fuera de la ventana legal de arrepentimiento. Si confirmás la cancelación voluntaria, se anularán las entradas y sus códigos QR de la orden y el pago simulado quedará marcado como reembolsado."}
                </Copy>
                <Copy muted size="small">
                  Nota: Venti opera con pagos simulados; no se realiza débito ni acreditación bancaria real.
                </Copy>
              </ConfirmModal>
              {purchase.status === "CONFIRMED" && (
                <Copy muted>
                  También podés gestionar el arrepentimiento entrada por entrada desde Mis entradas.
                </Copy>
              )}
              <Copy muted>
                Simulación académica: los datos de la tarjeta nunca se almacenan ni se envían a la base de datos.
              </Copy>
            </Card>
          </View>
          {(purchase.payments?.length ?? 0) > 0 && (
            <View
              style={{
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                flexBasis: mobile ? "auto" : 360,
                width: mobile ? "100%" : undefined,
                maxWidth: "100%",
              }}
            >
              <Card>
                <SectionHeader title={`Comprobantes de pago${refundLabel(purchase)}`} />
                {purchase.refunded_at && <Copy muted>Reembolso: {dateLabel(purchase.refunded_at)}</Copy>}
                {purchase.payments?.map((payment) => (
                  <Copy key={payment.id} muted>
                    {payment.simulated_reference} · {statusLabel(payment.status)} · {money(payment.amount)} · {dateLabel(payment.processed_at)}
                    {payment.refunded_at ? ` · Reembolsado ${dateLabel(payment.refunded_at)}` : ""}
                  </Copy>
                ))}
              </Card>
            </View>
          )}
        </BentoGrid>
      )}
    </Page>
  );
}
