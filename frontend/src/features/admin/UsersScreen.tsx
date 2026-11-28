import { useState } from "react";
import { Image, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useAuth } from "../../contexts/AuthContext";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useResource } from "../../hooks/useResource";
import { api } from "../../services/api";
import { query } from "../../services/http";
import {
  ASSIGNABLE_ROLES,
  ROLE_LABELS,
  ROLES,
  type AdminProfileRequest,
  type AdminUser,
  type AdminUserTicket,
  type AuditAction,
  type AuditEntity,
  type AuditEntry,
  type Role,
  type RoleChange,
} from "../../types/api";
import {
  ActionFeedback,
  BentoGrid,
  Button,
  Card,
  Copy,
  Field,
  Page,
  Pager,
  ResourceState,
  colors,
  dateLabel,
  radius,
  statusLabel,
  styles,
  useAction,
  useBento,
} from "../../components/ui";

const fullName = (user: {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}) =>
  [user.first_name, user.last_name].filter(Boolean).join(" ") ||
  user.email ||
  "Cuenta sin nombre";

export const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Activa",
  BLOCKED: "Suspendida",
  DELETED: "Eliminada",
};

const profiles = (roles: Role[]) =>
  roles.length ? roles.map((role) => ROLE_LABELS[role]).join(" · ") : "Sin perfiles";

// GET /admin/profile-requests (users.manage): pending requests first. Approving grants the profile; rejecting needs a reason.
function ProfileRequestsPanel() {
  const requests = useResource<AdminProfileRequest[]>("/admin/profile-requests?status=PENDING&limit=50");
  const action = useAction();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const decide = (item: AdminProfileRequest, approve: boolean) =>
    action.run(async () => {
      const reason = reasons[item.id]?.trim() ?? "";
      if (!approve && reason.length < 3) throw new Error("Indicá el motivo del rechazo (mínimo 3 caracteres).");
      await api.request(`/admin/profile-requests/${item.id}/${approve ? "approve" : "reject"}`, {
        method: "POST",
        body: approve ? (reason ? { reason } : {}) : { reason },
      });
      action.setMessage(
        approve
          ? `${ROLE_LABELS[item.role]} concedido a ${item.email ?? "la cuenta"}.`
          : `Solicitud rechazada: ${item.email ?? "la cuenta"}.`,
      );
    });
  return (
    <Card variant="featured">
      <View style={styles.between}>
        <Copy size="subheading" weight="700">Solicitudes de perfil pendientes</Copy>
        <View style={styles.badge}>
          <Copy size="label" color={colors.accentText}>REVISIÓN</Copy>
        </View>
      </View>
      <ActionFeedback action={action} />
      <ResourceState
        {...requests}
        empty={requests.result?.data.length === 0}
        retry={() => void requests.reload()}
      />
      {requests.result?.data.map((item) => (
        <Card key={item.id} variant="subtle">
          <Copy weight="700">
            {ROLE_LABELS[item.role]} · {`${item.first_name ?? ""} ${item.last_name ?? ""}`.trim() || item.email || "Usuario"}
          </Copy>
          <Copy muted size="small">
            {item.email ?? "sin email"} · pedido el {dateLabel(item.created_at)}
            {item.reason ? ` · ${item.reason}` : ""}
          </Copy>
          <Field
            label={`Motivo del rechazo para ${item.email ?? "la solicitud"}`}
            value={reasons[item.id] ?? ""}
            onChangeText={(value) => setReasons((current) => ({ ...current, [item.id]: value }))}
          />
          <View style={styles.row}>
            <Button title={`Aprobar ${ROLE_LABELS[item.role]}`} disabled={action.busy} onPress={() => void decide(item, true)} />
            <Button title="Rechazar solicitud" secondary danger disabled={action.busy} onPress={() => void decide(item, false)} />
          </View>
        </Card>
      ))}
    </Card>
  );
}

// GET /admin/users (users.manage). Search covers email and name; the filter uses role codes.
export default function UsersScreen() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [role, setRole] = useState<Role | "">("");
  const [status, setStatus] = useState("");
  const resource = useResource<AdminUser[]>(
    `/admin/users${query({ page, q: debouncedSearch.trim(), role: role || undefined, status: status || undefined })}`,
  );
  const bento = useBento();
  const cols = bento.isDesktop ? 2 : 1;

  return (
    <Page
      title="Usuarios"
      subtitle="Asigná y quitá perfiles de forma aditiva, suspendé o reactivá cuentas. Cada cambio queda registrado en la auditoría."
    >
      <View style={styles.row}>
        <Button title="Ver auditoría" secondary onPress={() => router.push("/admin/audit")} />
      </View>
      <ProfileRequestsPanel />
      <Card variant="subtle">
        <Field
          label="Buscar por nombre o email"
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPage(1);
          }}
        />
        <View style={styles.row}>
          {["", ...ROLES].map((value) => (
            <Button
              key={value || "all"}
              title={value ? ROLE_LABELS[value as Role] : "Todos"}
              secondary={role !== value}
              onPress={() => {
                setRole(value as Role | "");
                setPage(1);
              }}
            />
          ))}
        </View>
        <View style={styles.row}>
          {["", "ACTIVE", "BLOCKED"].map((value) => (
            <Button
              key={value || "any"}
              title={value ? STATUS_LABELS[value] : "Cualquier estado"}
              secondary={status !== value}
              onPress={() => {
                setStatus(value);
                setPage(1);
              }}
            />
          ))}
        </View>
      </Card>
      <ResourceState
        {...resource}
        empty={resource.result?.data.length === 0}
        retry={() => void resource.reload()}
      />
      <BentoGrid>
        {resource.result?.data.map((user) => (
          <View key={user.id} style={bento.cell(1, cols)}>
            <Card style={{ flex: 1, justifyContent: "space-between" }}>
              <View style={{ gap: 6 }}>
                <View style={styles.between}>
                  <Copy size="subheading" weight="700">{fullName(user)}</Copy>
                  <View style={user.status === "ACTIVE" ? styles.badge : styles.badgeMuted}>
                    <Copy size="label" color={user.status === "ACTIVE" ? colors.accentText : colors.muted}>
                      {STATUS_LABELS[user.status] ?? user.status}
                    </Copy>
                  </View>
                </View>
                <Copy muted size="small">
                  {user.email ?? "sin email"} · {STATUS_LABELS[user.status] ?? user.status}
                  {user.is_guest ? " · invitado" : ""}
                </Copy>
                <Copy muted size="small">Perfiles activos: {profiles(user.roles)}</Copy>
              </View>
              <Button
                title={`Gestionar cuenta de ${fullName(user)}`}
                onPress={() => router.push(`/admin/users/${user.id}`)}
              />
            </Card>
          </View>
        ))}
      </BentoGrid>
      <Pager pagination={resource.result?.pagination} onPage={setPage} />
    </Page>
  );
}

// POST /admin/users/:id/roles and DELETE /admin/users/:id/roles/:role. The API refuses to
// leave an account without enabling profiles (LAST_ROLE) or the platform without an active ADMIN (LAST_ADMIN).
export function UserScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const auth = useAuth();
  const resource = useResource<AdminUser>(`/admin/users/${id}`);
  const activeAdmins = useResource<AdminUser[]>("/admin/users?role=ADMIN&status=ACTIVE&limit=2");
  const audit = useResource<AuditEntry[]>(
    `/admin/audit${query({ target_user_id: id, limit: 10 })}`,
  );
  const user = resource.result?.data;
  const action = useAction();
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState<Role | null>(null);
  const [statusReason, setStatusReason] = useState("");
  const [confirmStatus, setConfirmStatus] = useState(false);
  const [ticketPage, setTicketPage] = useState(1);
  const [ticketSearch, setTicketSearch] = useState("");
  const [ticketSection, setTicketSection] = useState<"all" | "upcoming" | "history">("all");
  const ticketsResource = useResource<AdminUserTicket[]>(
    id
      ? `/admin/users/${id}/tickets${query({
          page: ticketPage,
          limit: 10,
          q: ticketSearch.trim() || undefined,
          section: ticketSection,
        })}`
      : null,
  );
  const bento = useBento();
  const cols = bento.isDesktop ? 2 : 1;

  const resendVerification = () =>
    action.run(async () => {
      const { data } = await api.request<{ message?: string }>(
        `/admin/users/${id}/resend-verification`,
        { method: "POST", body: {} },
      );
      action.setMessage(data.message ?? "Correo de verificación reenviado.");
    });

  // POST /admin/users/:id/suspend (motivo obligatorio) y /reactivate. Suspender cierra las sesiones de la cuenta.
  const changeStatus = (suspend: boolean) =>
    action.run(async () => {
      if (suspend && statusReason.trim().length < 3)
        throw new Error("Indicá el motivo de la suspensión (mínimo 3 caracteres).");
      await api.request<AdminUser>(`/admin/users/${id}/${suspend ? "suspend" : "reactivate"}`, {
        method: "POST",
        body: { reason: statusReason.trim() || null },
      });
      setConfirmStatus(false);
      setStatusReason("");
      action.setMessage(suspend ? "Cuenta suspendida y sesiones cerradas." : "Cuenta reactivada.");
    });

  const apply = (role: Role, grant: boolean) =>
    action.run(async () => {
      const { data } = await api.request<RoleChange>(
        grant
          ? `/admin/users/${id}/roles`
          : `/admin/users/${id}/roles/${role}/delete`,
        { method: "POST", body: grant ? { role, reason: reason.trim() || null } : { reason: reason.trim() || null } },
      );
      setConfirm(null);
      setReason("");
      if (auth.user?.id === id) {
        await auth.reloadAccess();
      }
      action.setMessage(
        data.changed
          ? `Perfil ${ROLE_LABELS[role]} ${grant ? "asignado" : "quitado"}.`
          : `La cuenta ya tenía el perfil ${ROLE_LABELS[role]}.`,
      );
    });

  const enablingRoles = user ? user.roles.filter((r) => r !== "GUEST") : [];
  const activeAdminCount = activeAdmins.result?.pagination?.total ?? 2;

  return (
    <Page title={user ? fullName(user) : "Cuenta"}>
      <ResourceState {...resource} retry={() => void resource.reload()} />
      <ActionFeedback action={action} />
      {user && (
        <BentoGrid>
          <View style={[bento.cell(1, cols), { gap: 16 }]}>
            <Card variant="featured">
              <View style={styles.between}>
                <Copy size="subheading" weight="700">
                  {user.email ?? "sin email"}
                </Copy>
                <View style={user.status === "ACTIVE" ? styles.badge : styles.badgeMuted}>
                  <Copy size="label" color={user.status === "ACTIVE" ? colors.accentText : colors.muted}>
                    {STATUS_LABELS[user.status] ?? user.status}
                  </Copy>
                </View>
              </View>
              <Copy muted size="small">
                Estado: {STATUS_LABELS[user.status] ?? user.status}
                {user.is_guest ? " · cuenta de invitado" : ""}
              </Copy>
              <Copy muted size="small">
                Fecha de creación (alta): {dateLabel(user.created_at)}
              </Copy>
              <Copy muted size="small">
                Último inicio de sesión:{" "}
                {user.last_login_at
                  ? dateLabel(user.last_login_at)
                  : "Sin registros (nunca inició sesión)"}
              </Copy>
              <Copy muted size="small">
                Verificación de email:{" "}
                {user.email_verified_at
                  ? `Verificado el ${dateLabel(user.email_verified_at)}`
                  : "Pendiente de verificación"}
              </Copy>
              <Copy muted size="small">Perfiles activos: {profiles(user.roles)}</Copy>
              {!user.email_verified_at && !user.is_guest && user.email && user.status === "ACTIVE" ? (
                <View style={{ paddingTop: 4, alignSelf: "flex-start" }}>
                  <Button
                    title="Reenviar verificación de email"
                    secondary
                    disabled={action.busy}
                    onPress={() => void resendVerification()}
                  />
                </View>
              ) : null}
            </Card>

            {["ACTIVE", "BLOCKED"].includes(user.status) && (
              <Card>
                <Copy size="subheading" weight="700">{user.status === "ACTIVE" ? "Suspender cuenta" : "Reactivar cuenta"}</Copy>
                <Copy muted size="small">
                  {user.status === "ACTIVE"
                    ? "La cuenta no podrá ingresar y se cierran sus sesiones. No se borra ningún dato."
                    : "La cuenta vuelve a poder ingresar con sus perfiles actuales."}
                </Copy>
                <Field
                  label={user.status === "ACTIVE" ? "Motivo (obligatorio, queda en la auditoría)" : "Motivo (opcional)"}
                  value={statusReason}
                  onChangeText={setStatusReason}
                />
                <Button
                  title={
                    user.status === "ACTIVE"
                      ? confirmStatus ? "Confirmar suspensión" : "Suspender cuenta"
                      : "Reactivar cuenta"
                  }
                  danger={user.status === "ACTIVE"}
                  secondary={user.status === "ACTIVE" && !confirmStatus}
                  disabled={action.busy}
                  onPress={() =>
                    user.status !== "ACTIVE"
                      ? void changeStatus(false)
                      : confirmStatus ? void changeStatus(true) : setConfirmStatus(true)
                  }
                />
              </Card>
            )}

            <Card>
              <Copy size="subheading" weight="700">Últimos cambios de esta cuenta</Copy>
              <ResourceState
                {...audit}
                empty={audit.result?.data.length === 0}
                retry={() => void audit.reload()}
              />
              {audit.result?.data.map((entry) => (
                <Copy key={entry.id} muted size="small">
                  {dateLabel(entry.created_at)} · {ACTIONS[entry.action] ?? entry.action} ·{" "}
                  {entry.role ? ROLE_LABELS[entry.role] : "—"}
                </Copy>
              ))}
            </Card>
          </View>

          <View style={[bento.cell(1, cols), { gap: 16 }]}>
            {(user.is_guest || user.status !== "ACTIVE") && (
              <Card variant="subtle">
                <Copy muted>
                  Solo se asignan perfiles a cuentas registradas y activas.
                </Copy>
              </Card>
            )}
            <Card>
              <Copy size="subheading" weight="700">Perfiles de la cuenta</Copy>
              <Copy muted size="small">
                Los perfiles son aditivos: podés asignar varios a la misma cuenta o quitar uno existente sin reemplazar los demás. Toda cuenta debe conservar al menos un perfil habilitante válido y el sistema siempre requiere al menos un Administrador activo.
              </Copy>
              <Field
                label="Motivo (opcional, queda en la auditoría)"
                value={reason}
                onChangeText={setReason}
              />
              <View style={{ gap: 10 }}>
                {ASSIGNABLE_ROLES.map((role) => {
                  const held = user.roles.includes(role);
                  const isOnlyEnablingRole = held && enablingRoles.length <= 1;
                  const isLastActiveAdmin =
                    held &&
                    role === "ADMIN" &&
                    user.status === "ACTIVE" &&
                    activeAdminCount <= 1;
                  const isSelfLastAdmin = isLastActiveAdmin && auth.user?.id === user.id;
                  const revokeBlocked = isOnlyEnablingRole || isLastActiveAdmin;

                  return (
                    <View
                      key={role}
                      style={{
                        paddingVertical: 10,
                        borderTopWidth: 1,
                        borderTopColor: colors.border,
                        gap: 6,
                      }}
                    >
                      <View style={styles.between}>
                        <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                          <Copy weight="600">
                            {ROLE_LABELS[role]} · {held ? "asignado" : "no asignado"}
                          </Copy>
                          {isSelfLastAdmin ? (
                            <Copy muted size="small">
                              Protegido: no podés quitarte Administración si sos el único administrador activo.
                            </Copy>
                          ) : isLastActiveAdmin ? (
                            <Copy muted size="small">
                              Protegido: es el último administrador activo de la plataforma.
                            </Copy>
                          ) : isOnlyEnablingRole ? (
                            <Copy muted size="small">
                              Protegido: la cuenta debe conservar al menos un perfil habilitante válido.
                            </Copy>
                          ) : null}
                        </View>
                        {held ? (
                          <Button
                            title={
                              confirm === role
                                ? `Confirmar quitar ${ROLE_LABELS[role]}`
                                : `Quitar ${ROLE_LABELS[role]}`
                            }
                            secondary
                            danger
                            disabled={action.busy || revokeBlocked}
                            onPress={() =>
                              confirm === role
                                ? void apply(role, false)
                                : setConfirm(role)
                            }
                          />
                        ) : (
                          <Button
                            title={`Asignar ${ROLE_LABELS[role]}`}
                            secondary
                            disabled={action.busy || user.is_guest || user.status !== "ACTIVE"}
                            onPress={() => void apply(role, true)}
                          />
                        )}
                      </View>
                    </View>
                  );
                })}
              </View>
            </Card>
          </View>
        </BentoGrid>
      )}
      {user && (
        <Card>
          <View style={styles.between}>
            <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
              <Copy size="subheading" weight="700">Entradas de la cuenta</Copy>
              <Copy muted size="small">
                Vista administrativa de solo lectura para soporte y trazabilidad. Por seguridad no muestra códigos QR ni secretos de validación.
              </Copy>
            </View>
            <View style={styles.badgeMuted}>
              <Copy size="label" muted>
                SOLO LECTURA
              </Copy>
            </View>
          </View>
          <Field
            label="Buscar por evento, código de compra, tipo de entrada o espacio"
            value={ticketSearch}
            onChangeText={(value) => {
              setTicketSearch(value);
              setTicketPage(1);
            }}
          />
          <View style={styles.row}>
            {(
              [
                { key: "all", label: "Todas" },
                {
                  key: "upcoming",
                  label: `Próximas${ticketsResource.result?.summary?.upcoming_total != null ? ` (${ticketsResource.result.summary.upcoming_total})` : ""}`,
                },
                {
                  key: "history",
                  label: `Historial${ticketsResource.result?.summary?.history_total != null ? ` (${ticketsResource.result.summary.history_total})` : ""}`,
                },
              ] as const
            ).map((tab) => (
              <Button
                key={tab.key}
                title={tab.label}
                secondary={ticketSection !== tab.key}
                onPress={() => {
                  setTicketSection(tab.key);
                  setTicketPage(1);
                }}
              />
            ))}
          </View>
          <ResourceState
            {...ticketsResource}
            empty={!ticketsResource.loading && ticketsResource.result?.data.length === 0}
            retry={() => void ticketsResource.reload()}
          />
          {!ticketsResource.loading && !ticketsResource.error && ticketsResource.result?.data.length === 0 ? (
            <Copy muted size="small">La cuenta no registra entradas para este filtro.</Copy>
          ) : null}
          <View style={{ gap: 10 }}>
            {ticketsResource.result?.data.map((ticket) => (
              <View
                key={ticket.id}
                style={{
                  padding: 12,
                  borderRadius: radius.md,
                  backgroundColor: colors.surfaceAlt,
                  borderWidth: 1,
                  borderColor: ticket.concert_status === "CANCELLED" ? colors.dangerBorder : colors.border,
                  flexDirection: bento.mobile ? "column" : "row",
                  gap: 12,
                  alignItems: bento.mobile ? "stretch" : "center",
                }}
              >
                {ticket.concert_image_url ? (
                  <Image
                    source={{ uri: ticket.concert_image_url }}
                    accessibilityLabel={ticket.concert_name}
                    style={{
                      width: bento.mobile ? "100%" : 76,
                      height: bento.mobile ? 120 : 76,
                      borderRadius: radius.sm,
                      backgroundColor: colors.surface,
                    }}
                    resizeMode="cover"
                  />
                ) : null}
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <View style={styles.between}>
                    <Copy weight="700">{ticket.concert_name}</Copy>
                    <View style={ticket.status === "VALID" && !ticket.is_past ? styles.badge : styles.badgeMuted}>
                      <Copy size="label" color={ticket.status === "VALID" && !ticket.is_past ? colors.accentText : colors.muted}>
                        {ticket.is_past ? "HISTORIAL" : "PRÓXIMA"} · {statusLabel(ticket.status).toUpperCase()}
                      </Copy>
                    </View>
                  </View>
                  <Copy muted size="small">
                    Fecha del evento: {dateLabel(ticket.start_datetime)}
                    {ticket.end_datetime ? ` → ${dateLabel(ticket.end_datetime)}` : ""} · Estado show: {statusLabel(ticket.concert_status)}
                  </Copy>
                  <Copy muted size="small">
                    Lugar: {[ticket.venue_name, ticket.venue_address, ticket.city_name].filter(Boolean).join(" · ") || "A confirmar"}
                  </Copy>
                  <Copy size="small">
                    {ticket.ticket_type_name} · Cantidad en ítem: {ticket.order_item_quantity} · Ref.: {ticket.ticket_reference}
                  </Copy>
                  <Copy muted size="small">
                    Compra {ticket.purchase_public_code} ({statusLabel(ticket.purchase_status)}) · Adquirida el {dateLabel(ticket.purchased_at)}
                    {ticket.used_at ? ` · Validada el ${dateLabel(ticket.used_at)}` : ""}
                  </Copy>
                  {ticket.cancellation_info ? (
                    <Copy size="small" color={colors.dangerText}>
                      Cancelación/Arrepentimiento: {ticket.cancellation_info.mode}
                      {ticket.cancellation_info.requested_at ? ` (${dateLabel(ticket.cancellation_info.requested_at)})` : ""}
                      {ticket.cancellation_info.refund_status ? ` · ${ticket.cancellation_info.refund_status}` : ""}
                    </Copy>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
          <Pager pagination={ticketsResource.result?.pagination} onPage={setTicketPage} />
        </Card>
      )}
    </Page>
  );
}

export const ACTIONS: Record<AuditAction, string> = {
  ROLE_GRANTED: "Perfil asignado",
  ROLE_REVOKED: "Perfil quitado",
  ROLE_SELF_ACTIVATED: "Perfil activado por el usuario",
  USER_SUSPENDED: "Cuenta suspendida",
  USER_REACTIVATED: "Cuenta reactivada",
  ORDER_PAYMENT_APPROVED: "Pago simulado aprobado",
  ORDER_PAYMENT_REJECTED: "Pago simulado rechazado",
  ORDER_REFUNDED: "Compra reembolsada",
  ORDER_CANCELLED: "Compra cancelada",
  TICKET_WITHDRAWN: "Arrepentimiento de entrada",
  SERVICE_PROVIDER_VERIFIED: "Empresa verificada",
  SERVICE_PROVIDER_UNVERIFIED: "Verificación quitada",
  ESTABLISHMENT_APPROVED: "Establecimiento aprobado",
  ESTABLISHMENT_REJECTED: "Establecimiento rechazado",
  CONCERT_PUBLISHED: "Concierto publicado",
  CONCERT_CANCELLED: "Concierto cancelado",
  CONCERT_RESCHEDULED: "Concierto reprogramado",
  RESERVATION_REFUNDED: "Reserva de espacio reembolsada",
  PROFILE_REQUESTED: "Solicitud de perfil",
  PROFILE_REQUEST_APPROVED: "Solicitud de perfil aprobada",
  PROFILE_REQUEST_REJECTED: "Solicitud de perfil rechazada",
  PROMOTION_CREATED: "Promoción creada",
  PROMOTION_UPDATED: "Promoción actualizada",
  PROMOTION_DEACTIVATED: "Promoción desactivada",
  PROMOTION_DELETED: "Promoción eliminada",
  VERIFICATION_RESENT: "Verificación reenviada",
};

const ENTITIES: Record<AuditEntity, string> = {
  USER: "Cuentas",
  ORDER: "Compras",
  TICKET: "Entradas",
  SERVICE_PROVIDER: "Empresas de servicios",
  ESTABLISHMENT: "Establecimientos",
  CONCERT: "Conciertos",
  RESERVATION: "Reservas de espacios",
  PROFILE_REQUEST: "Solicitudes de perfil",
  PROMOTION: "Promociones",
};

// GET /admin/audit (users.manage), newest first, filterable by target or actor.
export function AuditScreen() {
  const [page, setPage] = useState(1);
  const [entity, setEntity] = useState<AuditEntity | "">("");
  const resource = useResource<AuditEntry[]>(
    `/admin/audit${query({
      page,
      entity_type: entity || undefined,
    })}`,
  );
  const bento = useBento();
  const cols = bento.isDesktop ? 2 : 1;

  // MySQL JSON arrives parsed, but a driver that hands it back as text must not break the list.
  const detail = (entry: AuditEntry) => {
    let details: Record<string, unknown> | null;
    try {
      details =
        typeof entry.details === "string"
          ? (JSON.parse(entry.details) as Record<string, unknown>)
          : entry.details;
    } catch {
      details = null;
    }
    const parts = [
      details?.target_email ? `Cuenta: ${String(details.target_email)}` : "",
      details?.reason ? `Motivo: ${String(details.reason)}` : "",
      details?.amount ? `Importe ${String(details.amount)} ${String(details.currency ?? "")}`.trim() : "",
    ];
    return parts.filter(Boolean).join(" · ");
  };
  return (
    <Page
      title="Auditoría"
      subtitle="Perfiles, suspensiones, pagos y reembolsos simulados, verificaciones, aprobación de espacios y estados de conciertos, de lo más nuevo a lo más viejo."
    >
      <View style={styles.row}>
        <Button title="Ver usuarios" secondary onPress={() => router.push("/admin/users")} />
      </View>
      <Card variant="subtle">
        <View style={styles.row}>
          {(["", "USER", "ORDER", "TICKET", "PROMOTION", "SERVICE_PROVIDER", "ESTABLISHMENT", "CONCERT", "RESERVATION", "PROFILE_REQUEST"] as const).map((value) => (
            <Button
              key={value || "all"}
              title={value ? ENTITIES[value] : "Todo"}
              secondary={entity !== value}
              onPress={() => {
                setEntity(value);
                setPage(1);
              }}
            />
          ))}
        </View>
      </Card>
      <ResourceState
        {...resource}
        empty={resource.result?.data.length === 0}
        retry={() => void resource.reload()}
      />
      <BentoGrid>
        {resource.result?.data.map((entry) => (
          <View key={entry.id} style={bento.cell(1, cols)}>
            <Card style={{ flex: 1, justifyContent: "space-between" }}>
              <View style={{ gap: 6 }}>
                <Copy weight="700">
                  {ACTIONS[entry.action] ?? entry.action}
                  {entry.action.startsWith("ROLE_") ? ` · ${entry.role ? ROLE_LABELS[entry.role] : "perfil eliminado"}` : ""}
                </Copy>
                <Copy muted size="small">
                  {dateLabel(entry.created_at)}
                  {entry.entity_type ? ` · ${ENTITIES[entry.entity_type]}` : ""}
                </Copy>
                {detail(entry) ? <Copy muted size="small">{detail(entry)}</Copy> : null}
              </View>
              {entry.target_user_id && (
                <Button
                  title="Ver cuenta afectada"
                  secondary
                  onPress={() => router.push(`/admin/users/${entry.target_user_id}`)}
                />
              )}
            </Card>
          </View>
        ))}
      </BentoGrid>
      <Pager pagination={resource.result?.pagination} onPage={setPage} />
    </Page>
  );
}
