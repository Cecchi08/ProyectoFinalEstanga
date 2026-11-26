import { useState } from "react";
import { View } from "react-native";
import { Button, ConfirmModal, Copy, colors, radius } from "../../components/ui";

// Resumen y modal compartido de condiciones de arrepentimiento y cancelación (Ley 24.240 art. 34, CCyC art. 1110, Disp. 954/2025).
export function WithdrawalConditionsModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  return (
    <ConfirmModal
      visible={visible}
      title="Derecho de arrepentimiento y cancelación"
      subtitle="Ley 24.240 art. 34 · Código Civil y Comercial art. 1110 · Disposición 954/2025"
      onClose={onClose}
      cancelLabel="Entendido"
    >
      <Copy>
        1. Plazo legal de arrepentimiento: Podés solicitar el arrepentimiento de compra dentro de los 10 días corridos contados desde la confirmación del pago o entrega de las entradas digitales (lo que ocurra primero).
      </Copy>
      <Copy>
        2. Límite de anticipación: Conforme a la Disposición 954/2025 para espectáculos y eventos con fecha determinada, el derecho de arrepentimiento solo puede ejercerse hasta 24 horas antes del horario de inicio del evento.
      </Copy>
      <Copy>
        3. Efecto sobre la entrada: Al confirmar el arrepentimiento, la entrada queda anulada inmediatamente y su código QR deja de ser válido para ingresar.
      </Copy>
      <Copy>
        4. Eventos cancelados o reprogramados: Si el organizador o administrador cancela un evento, no se aplica el límite de 10 días ni el régimen de arrepentimiento del comprador: tus entradas quedan inhabilitadas y podés gestionar la devolución desde el flujo específico de evento cancelado. En caso de reprogramación, podés conservar la entrada vigente o solicitar la cancelación según disponibilidad.
      </Copy>
      <Copy muted size="small">
        Nota del entorno: los pagos en Venti se procesan de forma simulada sin débito real; las devoluciones también se registran en estado simulado para seguimiento administrativo.
      </Copy>
    </ConfirmModal>
  );
}

export function WithdrawalPolicyBanner({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <View
      style={{
        padding: compact ? 12 : 14,
        borderRadius: radius.md,
        backgroundColor: colors.surfaceAlt,
        borderWidth: 1,
        borderColor: colors.border,
        gap: 8,
      }}
    >
      <Copy strong size="small">
        Derecho de arrepentimiento (Ley 24.240 / Disp. 954/2025)
      </Copy>
      <Copy muted size="small">
        Tenés hasta 10 días corridos desde la compra o entrega de la entrada para arrepentirte, siempre que falten al menos 24 horas para el inicio del evento. Luego de confirmar la compra podrás gestionarlo desde Mis entradas o Mis compras.
      </Copy>
      <View style={{ alignSelf: "flex-start" }}>
        <Button
          title="Ver condiciones completas"
          secondary
          onPress={() => setOpen(true)}
        />
      </View>
      <WithdrawalConditionsModal visible={open} onClose={() => setOpen(false)} />
    </View>
  );
}

