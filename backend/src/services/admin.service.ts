import { AppError } from '../utils/app-error.util.js';
import { AdminRepository } from '../repositories/admin.repository.ts';
import { MysqlAuthRepository } from '../repositories/mysql.repository.js';
import { SELF_SERVICE_ROLES } from '../types/auth.types.js';
import { REQUESTABLE_ROLES } from '../types/auth.types.js';
import { hashToken, randomToken } from '../utils/token.util.js';
import { isConcertPast } from '../utils/withdrawal.util.ts';
import type { Database, Principal } from '../types/management.types.ts';
import type { AuditQuery, OrganizationQuery, ProfileRequestQuery, UserQuery, UserTicketsQuery } from '../validators/admin.schemas.ts';

const fail = (status: number, code: string, message: string): never => { throw new AppError(status, code, message, undefined); };
const SELF_SERVICE = new Set(SELF_SERVICE_ROLES);
const REQUESTABLE = new Set(REQUESTABLE_ROLES);
const required = <T>(value: T | undefined, message: string): T => value ?? fail(404, 'NOT_FOUND', message);

interface AdminEmailMessage {
    kind: 'suspension' | 'reactivation' | 'verification';
    to: string;
    reason?: string;
    userName?: string;
    token?: string;
}

// Servicio de administración de usuarios, auditoría, perfiles y notificaciones por correo de estado de cuenta.
export class AdminService {
    constructor(
        private readonly db: Database,
        private readonly mailer?: { enqueue(msg: AdminEmailMessage): void },
        private readonly emailVerificationHours = 24,
    ) {}
    private run<T>(write: boolean, work: (repo: AdminRepository) => Promise<T>): Promise<T> {
        const execute = (repo: { connection: ConstructorParameters<typeof AdminRepository>[0] }) => work(new AdminRepository(repo.connection));
        return write ? this.db.transaction(execute) : this.db.read(execute);
    }
    users(query: UserQuery) { return this.run(false, repo => repo.users(query)); }
    user(id: string) { return this.run(false, async repo => await repo.user(id) ?? fail(404, 'NOT_FOUND', 'Usuario inexistente.')); }
    userTickets(userId: string, query: UserTicketsQuery) {
        return this.run(false, async repo => {
            await repo.user(userId) ?? fail(404, 'NOT_FOUND', 'Usuario inexistente.');
            const result = await repo.userTickets(userId, query);
            const now = new Date();
            const safeData = result.data.map(row => {
                const { cancellation_details, cancellation_at, qr_token: _ignoredQr, ...safe } = row as Record<string, unknown>;
                let details: Record<string, unknown> | null = null;
                if (cancellation_details && typeof cancellation_details === 'object') {
                    details = cancellation_details as Record<string, unknown>;
                } else if (typeof cancellation_details === 'string') {
                    try {
                        details = JSON.parse(cancellation_details) as Record<string, unknown>;
                    } catch {
                        details = null;
                    }
                }
                const past = isConcertPast({
                    status: safe.concert_status as string | null | undefined,
                    start_datetime: safe.start_datetime as Date | string | null | undefined,
                    end_datetime: safe.end_datetime as Date | string | null | undefined,
                }, now);
                return {
                    ...safe,
                    order_item_quantity: Number(safe.order_item_quantity ?? 1),
                    is_past: past,
                    cancellation_info: safe.status === 'CANCELLED' || safe.concert_status === 'CANCELLED' || details
                        ? {
                            mode: String(details?.mode ?? (safe.concert_status === 'CANCELLED' ? 'EVENT_CANCELLED' : 'CANCELLED')),
                            requested_at: details?.requested_at ?? cancellation_at ?? null,
                            refund_status: String(details?.refund_mode ?? (safe.refund_status === 'REFUNDED' ? 'SIMULATED_REFUNDED' : 'NONE')),
                          }
                        : null,
                };
            });
            return { ...result, data: safeData };
        });
    }
    async resendVerification(userId: string, actor: Principal) {
        const result = await this.run(true, async repo => {
            const target = await repo.lockUser(userId) ?? fail(404, 'NOT_FOUND', 'Usuario inexistente.');
            if (target.is_guest || !target.email) return fail(422, 'USER_NOT_ELIGIBLE', 'La cuenta no tiene email registrado.');
            if (target.status !== 'ACTIVE') return fail(409, 'INVALID_STATE', 'La cuenta no está activa.');
            if (target.email_verified_at) return fail(409, 'ALREADY_VERIFIED', 'El email de esta cuenta ya fue verificado.');
            const authRepo = new MysqlAuthRepository(repo.connection);
            const token = randomToken();
            const ttlMs = this.emailVerificationHours * 3600000;
            await authRepo.invalidateUserTokens('verification', userId);
            await authRepo.insertToken('verification', userId, hashToken(token), new Date(Date.now() + ttlMs));
            await repo.audit({
                actor: actor.id,
                action: 'VERIFICATION_RESENT',
                target: userId,
                entity: { type: 'USER', id: userId },
                details: { target_email: target.email },
            });
            return { to: target.email, kind: 'verification' as const, token };
        });
        if (this.mailer) {
            try {
                this.mailer.enqueue(result);
            } catch (err) {
                console.error('[ADMIN_RESEND_VERIFICATION_EMAIL_ERROR]:', err);
            }
        }
        return { message: 'Se reenvió el correo de verificación a la casilla de la cuenta.' };
    }
    auditLog(query: AuditQuery) { return this.run(false, repo => repo.auditLog(query)); }
    organizations(query: OrganizationQuery) { return this.run(false, repo => repo.organizations(query)); }
    // Suspensión de usuario con registro de auditoría y notificación por correo electrónico.
    async suspend(userId: string, reason: string, actor: Principal) {
        const result = await this.run(true, async repo => {
            if (userId === actor.id) fail(409, 'SELF_SUSPEND', 'No podés suspender tu propia cuenta.');
            const { role, user } = await this.lock(repo, 'ADMIN', userId);
            if (user.status !== 'ACTIVE') fail(409, 'INVALID_STATE', 'Solo se suspende una cuenta activa.');
            if (await repo.isAdmin(userId) && await repo.activeHolders(role.id) <= 1) fail(409, 'LAST_ADMIN', 'La plataforma necesita al menos un ADMIN activo.');
            await repo.setStatus(userId, 'BLOCKED');
            const sessions = await repo.revokeSessions(userId);
            await repo.audit({ actor: actor.id, action: 'USER_SUSPENDED', target: userId, entity: { type: 'USER', id: userId },
                details: { reason, target_email: user.email, revoked_sessions: sessions } });
            const updated = await repo.user(userId);
            const firstName = typeof updated?.first_name === 'string' ? updated.first_name : '';
            const lastName = typeof updated?.last_name === 'string' ? updated.last_name : '';
            return { user: updated, email: user.email, name: `${firstName} ${lastName}`.trim() };
        });

        // Envío asíncrono del correo tras persistencia exitosa. Errores de entrega no revierten la operación.
        if (this.mailer && result.email) {
            try {
                this.mailer.enqueue({
                    kind: 'suspension',
                    to: result.email,
                    reason,
                    userName: result.name || undefined,
                });
            } catch (err) {
                console.error('[ADMIN_SUSPEND_EMAIL_ERROR] Error al encolar correo de suspensión:', err);
            }
        }
        return result.user;
    }
    // Reactivación de usuario con registro de auditoría y notificación por correo electrónico.
    async reactivate(userId: string, reason: string | null | undefined, actor: Principal) {
        const result = await this.run(true, async repo => {
            const { user } = await this.lock(repo, 'ADMIN', userId);
            if (user.status !== 'BLOCKED') fail(409, 'INVALID_STATE', 'Solo se reactiva una cuenta suspendida.');
            await repo.setStatus(userId, 'ACTIVE');
            await repo.audit({ actor: actor.id, action: 'USER_REACTIVATED', target: userId, entity: { type: 'USER', id: userId },
                details: { reason: reason ?? null, target_email: user.email } });
            const updated = await repo.user(userId);
            const firstName = typeof updated?.first_name === 'string' ? updated.first_name : '';
            const lastName = typeof updated?.last_name === 'string' ? updated.last_name : '';
            return { user: updated, email: user.email, name: `${firstName} ${lastName}`.trim() };
        });

        // Envío asíncrono del correo tras persistencia exitosa. Errores de entrega no revierten la operación.
        if (this.mailer && result.email) {
            try {
                this.mailer.enqueue({
                    kind: 'reactivation',
                    to: result.email,
                    reason: reason ?? undefined,
                    userName: result.name || undefined,
                });
            } catch (err) {
                console.error('[ADMIN_REACTIVATE_EMAIL_ERROR] Error al encolar correo de reactivación:', err);
            }
        }
        return result.user;
    }
    // The change and its audit row commit together: a role change is never left unrecorded.
    grant(userId: string, role: string, reason: string | null | undefined, actor: Principal, replace = false) {
        return this.run(true, async repo => {
            const target = await this.lock(repo, role, userId);
            if (target.user.is_guest || target.user.status !== 'ACTIVE') fail(422, 'USER_NOT_ELIGIBLE', 'Solo se asignan perfiles a cuentas registradas y activas.');
            if (replace && role !== 'ADMIN' && await repo.isAdmin(userId)) {
                const adminRole = await repo.lockRole('ADMIN');
                if (adminRole && target.user.status === 'ACTIVE' && await repo.activeHolders(adminRole.id) <= 1)
                    fail(409, 'LAST_ADMIN', 'La plataforma necesita al menos un ADMIN activo.');
            }
            const details = { role, reason: reason ?? null, target_email: target.user.email };
            if (!replace) {
                // Additive: the account keeps every profile it already had.
                const changed = await repo.grant(userId, target.role.id) === 1;
                if (changed) await repo.audit({ actor: actor.id, action: 'ROLE_GRANTED', target: userId, roleId: target.role.id, details });
                return { changed, user: await repo.user(userId) };
            }
            const result = await repo.setSingleRole(userId, target.role.id);
            // Every profile removed by the legacy replace mode is recorded like an individual revocation.
            for (const removed of result.removed) await repo.audit({ actor: actor.id, action: 'ROLE_REVOKED', target: userId, roleId: removed.id,
                details: { role: removed.code, reason: reason ?? null, target_email: target.user.email, replaced_by: role } });
            if (result.changed) await repo.audit({ actor: actor.id, action: 'ROLE_GRANTED', target: userId, roleId: target.role.id, details });
            return { changed: result.changed, user: await repo.user(userId) };
        });
    }
    revoke(userId: string, role: string, reason: string | null | undefined, actor: Principal) {
        return this.run(true, async repo => {
            const target = await this.lock(repo, role, userId);
            if (!await repo.hasRole(userId, target.role.id)) fail(404, 'ROLE_NOT_GRANTED', 'La cuenta no tiene ese perfil.');
            if (role === 'ADMIN' && target.user.status === 'ACTIVE' && await repo.activeHolders(target.role.id) <= 1)
                fail(409, 'LAST_ADMIN', userId === actor.id
                    ? 'No podés quitarte el perfil ADMIN: sos el último administrador activo de la plataforma.'
                    : 'La plataforma necesita al menos un ADMIN activo.');
            // Login refuses accounts without roles (NO_ROLES): the account must keep at least one enabling profile (GUEST does not count).
            if (await repo.enablingRoleCount(userId) <= 1) fail(409, 'LAST_ROLE', 'La cuenta debe conservar al menos un perfil.');
            await repo.revoke(userId, target.role.id);
            await repo.audit({ actor: actor.id, action: 'ROLE_REVOKED', target: userId, roleId: target.role.id,
                details: { role, reason: reason ?? null, target_email: target.user.email } });
            return { changed: true, user: await repo.user(userId) };
        });
    }
    // Self-service profiles (SELF_SERVICE_ROLES): the person activates them for their own account, audited like an admin grant.
    // Requestable profiles (REQUESTABLE_ROLES) stay pending until an ADMIN decides; `pending` tells the app which ones wait.
    profiles(user: Principal) {
        const held = new Set(user.roles);
        return this.run(false, async repo => {
            const requests = await repo.myProfileRequests(user.id);
            const pending = new Set(requests.filter(request => request.status === 'PENDING').map(request => String(request.role)));
            return {
                roles: user.roles, permissions: user.permissions,
                self_service: (await repo.roleCatalog(SELF_SERVICE_ROLES)).map(role => ({ ...role, active: held.has(String(role.code)) })),
                requestable: (await repo.roleCatalog(REQUESTABLE_ROLES)).map(role => ({ ...role, active: held.has(String(role.code)), pending: pending.has(String(role.code)) })),
                requests,
            };
        });
    }
    // The person asks for a business profile; nothing changes until an ADMIN approves it.
    requestProfile(role: string, reason: string | null | undefined, user: Principal) {
        return this.run(true, async repo => {
            if (SELF_SERVICE.has(role)) fail(422, 'SELF_SERVICE_PROFILE', 'Ese perfil se activa directamente desde Mis perfiles.');
            if (!REQUESTABLE.has(role)) fail(422, 'NOT_REQUESTABLE', 'Ese perfil no se puede solicitar.');
            const target = await this.lock(repo, role, user.id);
            if (target.user.is_guest || target.user.status !== 'ACTIVE') fail(422, 'USER_NOT_ELIGIBLE', 'Solo una cuenta registrada y activa solicita perfiles.');
            if (await repo.hasRole(user.id, target.role.id)) fail(409, 'ALREADY_HELD', 'La cuenta ya tiene ese perfil.');
            // Locked on the user above: two concurrent requests for the same profile cannot both pass this check.
            if (await repo.pendingRequest(user.id, target.role.id)) fail(409, 'REQUEST_PENDING', 'Ya tenés una solicitud pendiente para ese perfil.');
            const id = await repo.createProfileRequest(user.id, target.role.id, reason);
            await repo.audit({ actor: user.id, action: 'PROFILE_REQUESTED', target: user.id, roleId: target.role.id,
                entity: { type: 'PROFILE_REQUEST', id }, details: { request_id: id, role, reason: reason ?? null } });
            return repo.profileRequest(id);
        });
    }
    myProfileRequests(user: Principal) { return this.run(false, repo => repo.myProfileRequests(user.id)); }
    profileRequests(query: ProfileRequestQuery) { return this.run(false, repo => repo.profileRequests(query)); }
    // Approving grants the profile in the same transaction; the audit rows commit with it.
    approveProfileRequest(id: string, note: string | null | undefined, actor: Principal) {
        return this.run(true, async repo => {
            const request = required(await repo.lockProfileRequest(id), 'Solicitud inexistente.');
            if (request.status !== 'PENDING') fail(409, 'INVALID_STATE', 'La solicitud ya fue decidida.');
            const role = await repo.roleById(String(request.role_id));
            const target = await this.lock(repo, String(role.code), String(request.user_id));
            if (target.user.is_guest || target.user.status !== 'ACTIVE') fail(422, 'USER_NOT_ELIGIBLE', 'La cuenta ya no está activa para recibir el perfil.');
            const changed = await repo.grant(String(request.user_id), target.role.id) === 1;
            if (changed) await repo.audit({ actor: actor.id, action: 'ROLE_GRANTED', target: String(request.user_id), roleId: target.role.id,
                details: { role: role.code, reason: note ?? null, target_email: target.user.email, profile_request_id: id } });
            await repo.decideProfileRequest(id, 'APPROVED', actor.id, note);
            await repo.audit({ actor: actor.id, action: 'PROFILE_REQUEST_APPROVED', target: String(request.user_id), roleId: target.role.id,
                entity: { type: 'PROFILE_REQUEST', id }, details: { request_id: id, role: role.code, note: note ?? null, target_email: target.user.email } });
            return repo.profileRequest(id);
        });
    }
    rejectProfileRequest(id: string, reason: string, actor: Principal) {
        return this.run(true, async repo => {
            const request = required(await repo.lockProfileRequest(id), 'Solicitud inexistente.');
            if (request.status !== 'PENDING') fail(409, 'INVALID_STATE', 'La solicitud ya fue decidida.');
            const role = await repo.roleById(String(request.role_id));
            await repo.decideProfileRequest(id, 'REJECTED', actor.id, reason);
            await repo.audit({ actor: actor.id, action: 'PROFILE_REQUEST_REJECTED', target: String(request.user_id), roleId: String(request.role_id),
                entity: { type: 'PROFILE_REQUEST', id }, details: { request_id: id, role: role.code, reason } });
            return repo.profileRequest(id);
        });
    }
    activate(role: string, user: Principal) {
        return this.run(true, async repo => {
            if (!SELF_SERVICE.has(role)) fail(403, 'ADMIN_APPROVAL_REQUIRED', 'Ese perfil lo activa un ADMIN.');
            const target = await this.lock(repo, role, user.id);
            if (target.user.is_guest || target.user.status !== 'ACTIVE') fail(422, 'USER_NOT_ELIGIBLE', 'Solo una cuenta registrada y activa activa perfiles.');
            const changed = await repo.grant(user.id, target.role.id) === 1;
            if (changed) await repo.audit({ actor: user.id, action: 'ROLE_SELF_ACTIVATED', target: user.id, roleId: target.role.id,
                details: { role, self_service: true, target_email: target.user.email } });
            // Same transaction and connection: the response already reflects the new grants.
            const access = await new MysqlAuthRepository(repo.connection).access(user.id);
            return { changed, ...access };
        });
    }
    private async lock(repo: AdminRepository, role: string, userId: string) {
        const lockedRole = await repo.lockRole(role) ?? fail(422, 'UNKNOWN_ROLE', 'Perfil inexistente.');
        const user = await repo.lockUser(userId) ?? fail(404, 'NOT_FOUND', 'Usuario inexistente.');
        return { role: lockedRole, user };
    }
}
