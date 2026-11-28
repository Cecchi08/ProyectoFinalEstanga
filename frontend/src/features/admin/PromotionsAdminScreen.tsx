// Pantalla de administración de promociones y cupones de descuento para Venti.
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useAuth } from "../../contexts/AuthContext";
import { useResource } from "../../hooks/useResource";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { api } from "../../services/api";
import { query } from "../../services/http";
import type { AdminPromotion } from "../../types/api";
import { fromArgDateTimeToUtcIso, toArgDateParts } from "../marketplace/time";
import {
  ActionFeedback,
  BentoGrid,
  Button,
  Card,
  Copy,
  DateTimeField,
  Field,
  FormScope,
  Page,
  Pager,
  ResourceState,
  SectionHeader,
  colors,
  dateLabel,
  money,
  styles,
  useAction,
  useBento,
  useForm,
} from "../../components/ui";
import { Select } from "../../components/ui/Select";
import { TagIcon } from "../../components/ui/icons";

const PROMO_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Activa",
  INACTIVE: "Inactiva",
  EXPIRED: "Vencida",
};

interface FormState {
  code: string;
  description: string;
  discountType: "PERCENTAGE" | "FIXED";
  discountValue: string;
  minOrderAmount: string;
  concertId: string;
  maxUses: string;
  validFrom: string;
  validUntil: string;
}

const makeDefaultForm = (): FormState => ({
  code: "",
  description: "",
  discountType: "PERCENTAGE",
  discountValue: "10.00",
  minOrderAmount: "0.00",
  concertId: "",
  maxUses: "",
  validFrom: toArgDateParts(new Date().toISOString())?.dateStr ?? new Date().toISOString().slice(0, 10),
  validUntil: toArgDateParts(new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString())?.dateStr ?? new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10),
});

function validatePromoForm(formData: FormState, isCreate: boolean) {
  if (isCreate && !formData.code.trim()) throw new Error("Ingresá el código promocional.");
  if (!formData.description.trim() || formData.description.trim().length < 3) {
    throw new Error("Ingresá una descripción de al menos 3 caracteres.");
  }
  const discountValue = Number(formData.discountValue);
  if (!Number.isFinite(discountValue) || discountValue <= 0) {
    throw new Error("El valor del descuento debe ser mayor a 0.");
  }
  if (formData.discountType === "PERCENTAGE" && discountValue > 100) {
    throw new Error("El porcentaje de descuento no puede superar el 100%.");
  }
  const minOrderAmount = Number(formData.minOrderAmount || 0);
  if (!Number.isFinite(minOrderAmount) || minOrderAmount < 0) {
    throw new Error("La compra mínima no puede ser negativa.");
  }
  const maxUsesRaw = formData.maxUses.trim();
  const maxUses = maxUsesRaw ? Number(maxUsesRaw) : null;
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses <= 0)) {
    throw new Error("El límite máximo de usos debe ser un entero positivo o quedar vacío.");
  }
  if (!formData.validFrom.trim() || !formData.validUntil.trim()) {
    throw new Error("Completá las fechas de vigencia desde y hasta.");
  }
  const fromYmd = toArgDateParts(formData.validFrom)?.dateStr ?? formData.validFrom.trim();
  const untilYmd = toArgDateParts(formData.validUntil)?.dateStr ?? formData.validUntil.trim();
  const validFrom = fromArgDateTimeToUtcIso(fromYmd, "00:00");
  const validUntil = new Date(`${untilYmd}T23:59:59.000-03:00`).toISOString();
  if (new Date(validUntil).getTime() <= new Date(validFrom).getTime()) {
    throw new Error("La fecha de fin debe ser posterior a la fecha de inicio.");
  }
  return {
    code: formData.code.trim().toUpperCase(),
    description: formData.description.trim(),
    discountType: formData.discountType,
    discountValue,
    minOrderAmount,
    concertId: formData.concertId.trim() || null,
    maxUses,
    validFrom,
    validUntil,
  };
}

function PromotionFormFields({
  formData,
  setFormData,
  isCreate,
}: {
  formData: FormState;
  setFormData: (next: FormState) => void;
  isCreate: boolean;
}) {
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.formRow}>
        {isCreate && (
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }}>
            <Field
              label="Código"
              required
              placeholder="Ej: TESTVENTI"
              value={formData.code}
              autoCapitalize="characters"
              onChangeText={(v) => setFormData({ ...formData, code: v.toUpperCase() })}
            />
          </View>
        )}
        <View style={{ gap: 6, flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 }}>
          <Copy size="label" muted>Tipo de Descuento</Copy>
          <View style={styles.row}>
            <Button
              title="Porcentaje (%)"
              secondary={formData.discountType !== "PERCENTAGE"}
              onPress={() => setFormData({ ...formData, discountType: "PERCENTAGE" })}
            />
            <Button
              title="Monto Fijo ($)"
              secondary={formData.discountType !== "FIXED"}
              onPress={() => setFormData({ ...formData, discountType: "FIXED" })}
            />
          </View>
        </View>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 130, minWidth: 0 }}>
          <Field
            label={formData.discountType === "PERCENTAGE" ? "Porcentaje (%)" : "Importe ($)"}
            required
            keyboardType="decimal-pad"
            placeholder="Ej: 10.00"
            value={formData.discountValue}
            onChangeText={(v) => setFormData({ ...formData, discountValue: v })}
          />
        </View>
      </View>

      <Field
        label="Descripción pública"
        required
        placeholder="Ej: 10% de descuento en entradas seleccionadas"
        value={formData.description}
        onChangeText={(v) => setFormData({ ...formData, description: v })}
      />

      <View style={styles.formRow}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0 }}>
          <Field
            label="Compra mínima ($)"
            keyboardType="decimal-pad"
            placeholder="0.00 para sin mínimo"
            value={formData.minOrderAmount}
            onChangeText={(v) => setFormData({ ...formData, minOrderAmount: v })}
          />
        </View>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Field
            label="Límite máx. usos"
            keyboardType="number-pad"
            placeholder="Vacío para ilimitado"
            value={formData.maxUses}
            onChangeText={(v) => setFormData({ ...formData, maxUses: v })}
          />
        </View>
        <View style={{ flex: 1, minWidth: 180 }}>
          <Select
            label="Concierto (opcional)"
            path="/concerts"
            values={formData.concertId ? [formData.concertId] : []}
            onChange={(vals) => setFormData({ ...formData, concertId: vals[0] ?? "" })}
          />
        </View>
      </View>

      <View style={styles.formRow}>
        <DateTimeField
          label="Válido desde"
          mode="date"
          value={formData.validFrom}
          onChange={(v) => setFormData({ ...formData, validFrom: v })}
        />
        <DateTimeField
          label="Válido hasta"
          mode="date"
          value={formData.validUntil}
          onChange={(v) => setFormData({ ...formData, validUntil: v })}
        />
      </View>
    </View>
  );
}

export default function PromotionsAdminScreen() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [editingPromo, setEditingPromo] = useState<AdminPromotion | null>(null);
  const [confirmDeletePromo, setConfirmDeletePromo] = useState<AdminPromotion | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [formData, setFormData] = useState<FormState>(makeDefaultForm);

  const action = useAction();
  const createForm = useForm();
  const editForm = useForm();
  const bento = useBento();
  const cols = bento.cols;

  const filterQuery = query({
    page,
    q: debouncedSearch.trim() || undefined,
    status: statusFilter === "ALL" ? undefined : statusFilter,
  });

  const resource = useResource<AdminPromotion[]>(
    can("orders.read_all", "catalogs.manage") ? `/admin/promotions${filterQuery}` : null,
  );

  const totalPages = resource.result?.pagination?.total_pages;
  useEffect(() => {
    if (totalPages !== undefined && totalPages >= 1 && page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const promos = resource.result?.data ?? [];

  const openCreate = () => {
    setEditingPromo(null);
    createForm.reset();
    setFormData(makeDefaultForm());
    setIsCreating(true);
  };

  const openEdit = (promo: AdminPromotion) => {
    setIsCreating(false);
    editForm.reset();
    setEditingPromo(promo);
    setFormData({
      code: promo.code,
      description: promo.description,
      discountType: promo.discount_type,
      discountValue: promo.discount_value,
      minOrderAmount: promo.min_order_amount,
      concertId: promo.concert_id || "",
      maxUses: promo.max_uses != null ? String(promo.max_uses) : "",
      validFrom: promo.valid_from
        ? (toArgDateParts(promo.valid_from)?.dateStr ?? new Date(promo.valid_from).toISOString().slice(0, 10))
        : "",
      validUntil: promo.valid_until
        ? (toArgDateParts(promo.valid_until)?.dateStr ?? new Date(promo.valid_until).toISOString().slice(0, 10))
        : "",
    });
  };

  const handleCreate = () =>
    action.run(async () => {
      createForm.assertValid();
      const body = validatePromoForm(formData, true);
      await api.request("/admin/promotions/create", { method: "POST", body });
      createForm.reset();
      setIsCreating(false);
      setFormData(makeDefaultForm());
      action.setMessage("Promoción creada con éxito.");
    });

  const handleUpdate = (id: string) =>
    action.run(async () => {
      editForm.assertValid();
      const { code: _ignoredCode, ...rest } = validatePromoForm(formData, false);
      await api.request(`/admin/promotions/${id}/update`, { method: "POST", body: rest });
      editForm.reset();
      setEditingPromo(null);
      action.setMessage("Promoción actualizada con éxito.");
    });

  const handleToggleStatus = (promo: AdminPromotion) =>
    action.run(async () => {
      const nextStatus = promo.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
      await api.request(`/admin/promotions/${promo.id}/update`, {
        method: "POST",
        body: { status: nextStatus },
      });
      action.setMessage(`Promoción ${nextStatus === "ACTIVE" ? "activada" : "desactivada"}.`);
    });

  const handleDelete = (promo: AdminPromotion) =>
    action.run(async () => {
      const res = await api.request<{ deleted: boolean; deactivated: boolean }>(`/admin/promotions/${promo.id}/delete`, {
        method: "POST",
      });
      setConfirmDeletePromo(null);
      if (editingPromo?.id === promo.id) setEditingPromo(null);
      action.setMessage(
        res.data?.deleted
          ? "Promoción eliminada definitivamente."
          : "Promoción con redenciones históricas desactivada.",
      );
    });

  return (
    <Page
      eyebrow="VENTI · ADMINISTRACIÓN"
      title="Promociones y Descuentos"
      subtitle="Administración de códigos de descuento, vigencia, topes de uso y asignación por concierto."
    >
      <ActionFeedback action={action} />

      <Card variant="featured">
        <View style={styles.between}>
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <TagIcon size={20} color={colors.accent} />
              <Copy size="subheading" weight="700">Gestión de Cupones</Copy>
            </View>
            <Copy muted>
              Creá códigos con porcentaje o monto fijo, asignados a un concierto específico o para toda la plataforma.
            </Copy>
          </View>
          <Button title="+ Crear Promoción" onPress={openCreate} />
        </View>

        <View style={[styles.row, { marginTop: 12 }]}>
          <View style={{ flex: 1, minWidth: 200 }}>
            <Field
              label="Buscar cupón"
              placeholder="Código o descripción..."
              value={search}
              onChangeText={(v) => {
                setSearch(v);
                setPage(1);
              }}
            />
          </View>
        </View>

        <View style={{ marginTop: 8, gap: 6 }}>
          <Copy size="label" muted>Filtrar por estado:</Copy>
          <View style={styles.row}>
            {(["ALL", "ACTIVE", "INACTIVE", "EXPIRED"] as const).map((s) => (
              <Button
                key={s}
                title={s === "ALL" ? "Todas" : PROMO_STATUS_LABELS[s]}
                secondary={statusFilter !== s}
                onPress={() => {
                  setStatusFilter(s);
                  setPage(1);
                }}
              />
            ))}
          </View>
        </View>
      </Card>

      {isCreating && (
        <Card variant="subtle">
          <SectionHeader
            title="Nueva Promoción"
            icon={<TagIcon size={18} color={colors.text} />}
            subtitle="Ingresá los datos del cupón. El código se guardará en mayúsculas sin espacios."
          />
          <FormScope form={createForm}>
            <PromotionFormFields formData={formData} setFormData={setFormData} isCreate />
            <View style={[styles.row, { justifyContent: "flex-end", marginTop: 8 }]}>
              <Button title="Cancelar" secondary onPress={() => setIsCreating(false)} />
              <Button title="Guardar Cupón" onPress={() => void handleCreate()} disabled={action.busy} />
            </View>
          </FormScope>
        </Card>
      )}

      {editingPromo && (
        <Card variant="subtle">
          <SectionHeader
            title={`Editar Cupón: ${editingPromo.code}`}
            icon={<TagIcon size={18} color={colors.text} />}
            subtitle="Modificá condiciones, porcentaje/importe, compra mínima, vigencia o límite de usos."
          />
          <FormScope form={editForm}>
            <PromotionFormFields formData={formData} setFormData={setFormData} isCreate={false} />
            <View style={[styles.row, { justifyContent: "flex-end", marginTop: 8 }]}>
              <Button title="Cancelar" secondary onPress={() => setEditingPromo(null)} />
              <Button title="Guardar cambios" onPress={() => void handleUpdate(editingPromo.id)} disabled={action.busy} />
            </View>
          </FormScope>
        </Card>
      )}

      <ResourceState {...resource} empty={promos.length === 0} retry={() => void resource.reload()} />

      {promos.length > 0 && (
        <BentoGrid>
          {promos.map((promo) => {
            const effectiveStatus =
              promo.effective_status ??
              (promo.status === "INACTIVE"
                ? "INACTIVE"
                : promo.valid_until && Date.parse(promo.valid_until) < Date.now()
                  ? "EXPIRED"
                  : promo.status);
            const isExhausted =
              promo.is_exhausted ?? (promo.max_uses != null && promo.current_uses >= promo.max_uses);
            const isExpired = promo.is_expired ?? effectiveStatus === "EXPIRED";
            const isActive = effectiveStatus === "ACTIVE" && !isExhausted;

            return (
              <View key={promo.id} style={[bento.cell(1, cols), { gap: 8 }]}>
                <Card>
                  <View style={styles.between}>
                    <View style={{ gap: 2 }}>
                      <Copy size="subheading" weight="700" color={colors.accent}>
                        {promo.code}
                      </Copy>
                      <Copy size="small" muted>
                        {promo.discount_type === "PERCENTAGE"
                          ? `${promo.discount_value}% OFF`
                          : `${money(promo.discount_value)} OFF`}
                        {Number(promo.min_order_amount) > 0 ? ` · Mín. ${money(promo.min_order_amount)}` : ""}
                      </Copy>
                    </View>
                    <View style={styles.row}>
                      {isExhausted && (
                        <View style={[styles.badgeMuted, { borderColor: colors.warningBorder, backgroundColor: colors.warningSoft }]}>
                          <Copy size="label" color={colors.warningText} weight="700">
                            AGOTADA
                          </Copy>
                        </View>
                      )}
                      <View
                        style={[
                          styles.badge,
                          {
                            backgroundColor: isActive
                              ? colors.primarySoft
                              : isExpired
                                ? colors.dangerSoft
                                : colors.surfaceAlt,
                            borderColor: isActive
                              ? colors.primary
                              : isExpired
                                ? colors.dangerBorder
                                : colors.border,
                          },
                        ]}
                      >
                        <Copy
                          size="label"
                          color={
                            isActive
                              ? colors.accent
                              : isExpired
                                ? colors.dangerText
                                : colors.muted
                          }
                          weight="700"
                        >
                          {PROMO_STATUS_LABELS[effectiveStatus] || effectiveStatus}
                        </Copy>
                      </View>
                    </View>
                  </View>

                  <Copy>{promo.description}</Copy>

                  <View style={{ gap: 2, paddingVertical: 4 }}>
                    <Copy size="small" muted>
                      Usos: <Copy strong size="small">{promo.current_uses}</Copy>
                      {promo.max_uses != null ? ` / ${promo.max_uses}` : " (sin tope)"}
                    </Copy>
                    {promo.concert_id ? (
                      <Copy size="small" muted>
                        Concierto: {promo.concert_title ? promo.concert_title : `ID #${promo.concert_id}`}
                      </Copy>
                    ) : (
                      <Copy size="small" muted>Aplica a: Todos los conciertos</Copy>
                    )}
                    <Copy size="small" muted>
                      Vigencia: {dateLabel(promo.valid_from)} al {dateLabel(promo.valid_until)}
                    </Copy>
                  </View>

                  <View style={[styles.row, { marginTop: 6, gap: 8 }]}>
                    <Button title="Editar" secondary onPress={() => openEdit(promo)} />
                    <Button
                      title={promo.status === "ACTIVE" ? "Desactivar" : "Activar"}
                      secondary
                      onPress={() => void handleToggleStatus(promo)}
                    />
                    <Button
                      title="Eliminar"
                      secondary
                      onPress={() => setConfirmDeletePromo(promo)}
                    />
                  </View>
                  {confirmDeletePromo?.id === promo.id && (
                    <Card variant="subtle" style={{ marginTop: 8, gap: 8 }}>
                      <Copy size="small" weight="700">
                        ¿Confirmás eliminar el cupón {promo.code}? Si ya tiene usos históricos pasará a Inactiva.
                      </Copy>
                      <View style={styles.row}>
                        <Button
                          title="Confirmar eliminación"
                          danger
                          disabled={action.busy}
                          onPress={() => void handleDelete(promo)}
                        />
                        <Button
                          title="Cancelar"
                          secondary
                          disabled={action.busy}
                          onPress={() => setConfirmDeletePromo(null)}
                        />
                      </View>
                    </Card>
                  )}
                </Card>
              </View>
            );
          })}
        </BentoGrid>
      )}

      <Pager pagination={resource.result?.pagination} onPage={setPage} />
    </Page>
  );
}
