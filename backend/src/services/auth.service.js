import bcrypt from 'bcrypt';
import { publicUser } from '../types/auth.types.js';
import { AppError, isDuplicate, unauthorized } from '../utils/app-error.util.js';
import { hashToken, randomToken } from '../utils/token.util.js';
const genericMessage = 'Si la cuenta cumple los requisitos, recibirás un email con instrucciones.';
export class AuthService {
    db;
    env;
    jwt;
    mailer;
    dummyHash;
    constructor(db, env, jwt, mailer) {
        this.db = db;
        this.env = env;
        this.jwt = jwt;
        this.mailer = mailer;
        this.dummyHash = bcrypt.hash(randomToken(), env.BCRYPT_ROUNDS);
    }
    active(user) {
        if (!user?.is_active)
            throw unauthorized();
    }
    verified(user) {
        if (this.env.REQUIRE_EMAIL_VERIFICATION && !user.email_verified_at)
            throw new AppError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verificá tu email antes de iniciar sesión.');
    }
    async issue(repo, user) {
        console.info('[AUTH_STAGE:issue:roles_start]');
        const roles = await repo.roles(user.id);
        console.info('[AUTH_STAGE:issue:roles_done]', `roles_count=${roles.length}`);
        if (!roles.length)
            throw new AppError(403, 'NO_ROLES', 'La cuenta no tiene permisos asignados.');
        console.info('[AUTH_STAGE:issue:generate_token]');
        const refreshToken = randomToken();
        const accessToken = this.jwt.sign(user.id, roles);
        console.info('[AUTH_STAGE:issue:insert_token]');
        await repo.insertToken('refresh', user.id, hashToken(refreshToken), new Date(Date.now() + this.env.REFRESH_TOKEN_EXPIRES_DAYS * 86400000));
        console.info('[AUTH_STAGE:issue:done]');
        return { user: publicUser(user), roles, accessToken, refreshToken, tokenType: 'Bearer', expiresIn: this.jwt.expiresIn };
    }
    async emailToken(repo, user, kind) {
        const token = randomToken();
        const ttl = kind === 'verification' ? this.env.EMAIL_VERIFICATION_EXPIRES_HOURS * 3600000 : this.env.PASSWORD_RESET_EXPIRES_MINUTES * 60000;
        await repo.invalidateUserTokens(kind, user.id);
        await repo.insertToken(kind, user.id, hashToken(token), new Date(Date.now() + ttl));
        return { to: user.email, kind, token };
    }
    /**
     * Registra una cuenta nueva por formulario tradicional.
     * Regla de seguridad: toda cuenta registrada públicamente inicia únicamente con el rol `COMPRADOR`.
     * Si la persona eligió un perfil profesional (`ORGANIZADOR`, `VENUE`, `EMPRESA_SERVICIOS`),
     * se crea además una solicitud `PENDING` en `profile_requests` para revisión administrativa.
     * @param {{ first_name: string, last_name: string, email: string, password: string, phone?: string | null, role?: string }} input Datos validados.
     * @returns {Promise<{ user: unknown, roles: string[], requested_role: string | null, message: string }>} Usuario creado y mensaje contextual.
     */
    async register(input) {
        const password_hash = await bcrypt.hash(input.password, this.env.BCRYPT_ROUNDS);
        const rawRequested = input.role === 'ESPACIO_FISICO' ? 'VENUE' : (input.role ?? 'COMPRADOR');
        const requiresApproval = ['ORGANIZADOR', 'VENUE', 'EMPRESA_SERVICIOS'].includes(rawRequested);
        try {
            const result = await this.db.transaction(async (repo) => {
                if (await repo.findUserByEmail(input.email))
                    throw new AppError(409, 'EMAIL_UNAVAILABLE', 'El email no está disponible.');
                const user = await repo.createUser({
                    first_name: input.first_name,
                    last_name: input.last_name,
                    email: input.email,
                    phone: input.phone ?? null,
                    password_hash,
                    email_verified_at: null,
                });
                // Nunca asignar roles comerciales ni administrativos directamente desde el registro público.
                await repo.initializeUser(user.id, 'COMPRADOR');
                if (requiresApproval && typeof repo.createProfileRequestOnRegister === 'function') {
                    await repo.createProfileRequestOnRegister(user.id, rawRequested);
                }
                const mail = await this.emailToken(repo, user, 'verification');
                return { user: publicUser(user), roles: await repo.roles(user.id), mail };
            });
            this.mailer.enqueue(result.mail);
            const message = requiresApproval
                ? 'Cuenta creada como Comprador. Revisá tu email para verificarla; tu solicitud de perfil profesional quedó pendiente de aprobación administrativa.'
                : rawRequested === 'ARTISTA'
                    ? 'Cuenta creada como Comprador. Revisá tu email para verificarla y activá tu perfil Artista desde Mis perfiles.'
                    : 'Cuenta creada. Revisá tu email para verificarla.';
            return {
                user: result.user,
                roles: result.roles,
                requested_role: rawRequested !== 'COMPRADOR' ? rawRequested : null,
                message,
            };
        }
        catch (error) {
            if (isDuplicate(error))
                throw new AppError(409, 'EMAIL_UNAVAILABLE', 'El email no está disponible.');
            throw error;
        }
    }
    async login(email, password) {
        console.info('[AUTH_STAGE:login:db_read_user_start]');
        const snapshot = await this.db.read(repo => repo.findUserByEmail(email));
        console.info('[AUTH_STAGE:login:db_read_user_done]', `user_found=${Boolean(snapshot)}`);
        console.info('[AUTH_STAGE:login:validate_credentials_start]');
        const valid = await bcrypt.compare(password, snapshot?.password_hash ?? await this.dummyHash);
        console.info('[AUTH_STAGE:login:validate_credentials_done]', `valid=${valid}`);
        if (!valid || !snapshot?.password_hash)
            throw unauthorized();
        console.info('[AUTH_STAGE:login:transaction_start]');
        return this.db.transaction(async (repo) => {
            console.info('[AUTH_STAGE:login:lock_user_start]');
            const user = await repo.findUserById(snapshot.id, true);
            this.active(user);
            if (user.password_hash !== snapshot.password_hash)
                throw unauthorized();
            this.verified(user);
            if (typeof repo.recordLogin === 'function') {
                const recorded = await repo.recordLogin(user.id);
                user.last_login_at = recorded ?? new Date();
            }
            console.info('[AUTH_STAGE:login:issue_start]');
            return this.issue(repo, user);
        });
    }
    async lockedToken(repo, kind, raw) {
        console.info(`[AUTH_STAGE:lockedToken:${kind}:find_start]`);
        const hash = hashToken(raw);
        const initial = await repo.findToken(kind, hash);
        console.info(`[AUTH_STAGE:lockedToken:${kind}:find_done]`, `token_found=${Boolean(initial)}`);
        if (!initial)
            throw unauthorized();
        // Toda operación bloquea al usuario antes que a las filas de tokens, incluido el restablecimiento de clave.
        console.info(`[AUTH_STAGE:lockedToken:${kind}:lock_user]`);
        const user = await repo.findUserById(initial.user_id, true);
        this.active(user);
        console.info(`[AUTH_STAGE:lockedToken:${kind}:lock_token]`);
        const token = await repo.findToken(kind, hash, true);
        if (!token || token.expires_at.getTime() <= Date.now() || token.revoked_at || token.used_at)
            throw unauthorized();
        return { user, token };
    }
    refresh(raw) {
        console.info('[AUTH_STAGE:refresh:transaction_start]');
        return this.db.transaction(async (repo) => {
            const { user, token } = await this.lockedToken(repo, 'refresh', raw);
            this.verified(user);
            console.info('[AUTH_STAGE:refresh:invalidate_token_start]');
            await repo.invalidateToken('refresh', token.id);
            console.info('[AUTH_STAGE:refresh:issue_start]');
            return this.issue(repo, user);
        });
    }
    async logout(raw) {
        await this.db.transaction(async (repo) => {
            const initial = await repo.findToken('refresh', hashToken(raw));
            if (!initial)
                return;
            await repo.findUserById(initial.user_id, true);
            await repo.invalidateToken('refresh', initial.id);
        });
        return { message: 'Sesión cerrada.' };
    }
    async me(id) {
        return this.db.read(async (repo) => {
            const user = await repo.findUserById(id);
            this.active(user);
            const { roles, permissions } = await repo.access(id);
            return { user: publicUser(user), roles, permissions, preferences: await repo.preferences(id) };
        });
    }
    async updateProfile(id, input) {
        const fields = {};
        for (const column of ['first_name', 'last_name', 'display_name', 'phone'])
            if (input[column] !== undefined) fields[column] = input[column];
        await this.db.transaction(async (repo) => {
            const user = await repo.findUserById(id, true);
            this.active(user);
            await repo.updateProfile(id, fields);
        });
        return this.me(id);
    }
    async principal(id) {
        return this.db.read(async (repo) => {
            const user = await repo.findUserById(id);
            this.active(user);
            this.verified(user);
            return { id: user.id, ...await repo.access(id) };
        });
    }
    async requestEmail(email, kind) {
        const mail = await this.db.transaction(async (repo) => {
            const user = await repo.findUserByEmail(email, true);
            if (!user?.is_active || (kind === 'verification' && user.email_verified_at))
                return null;
            return this.emailToken(repo, user, kind);
        });
        if (mail)
            this.mailer.enqueue(mail);
        return { message: genericMessage };
    }
    async verifyEmail(raw) {
        await this.db.transaction(async (repo) => {
            const { user } = await this.lockedToken(repo, 'verification', raw);
            await repo.markVerified(user.id);
            await repo.invalidateUserTokens('verification', user.id);
        });
        return { message: 'Email verificado.' };
    }
    async resetPassword(raw, password) {
        const hash = await bcrypt.hash(password, this.env.BCRYPT_ROUNDS);
        await this.db.transaction(async (repo) => {
            const { user } = await this.lockedToken(repo, 'reset', raw);
            await repo.setPassword(user.id, hash);
            await repo.invalidateUserTokens('reset', user.id);
            await repo.invalidateUserTokens('refresh', user.id);
        });
        return { message: 'Contraseña actualizada. Iniciá sesión nuevamente.' };
    }
    /**
     * Resuelve o crea la identidad local asociada a un inicio o vinculación OAuth externa.
     * Reglas anti-apropiación (anti-takeover):
     * - Si el proveedor ya está vinculado a `(provider, subject)`, solo marca el correo como verificado
     *   cuando `identity.emailVerified === true` y coincide con el correo de la cuenta.
     * - Al ingresar por primera vez con un email ya existente en `users`, **solo** vincula automáticamente
     *   si tanto el proveedor (`identity.emailVerified`) como la cuenta local (`user.email_verified_at`)
     *   tienen el correo verificado. En caso contrario exige `409 OAUTH_LINK_REQUIRED`.
     * - Si se crea una cuenta nueva con correo no verificado por el proveedor (ej. Facebook), se envía correo
     *   de validación y se informa `403 EMAIL_VERIFICATION_REQUIRED` tras confirmar la transacción.
     * @param {{ provider: string, subject: string, email: string | null, emailVerified: boolean, firstName: string, lastName: string }} identity Perfil del proveedor.
     * @param {string} [linkUserId] ID de usuario autenticado si proviene de vinculación explícita `/link`.
     * @returns {Promise<string>} ID del usuario verificado listo para emitir sesión.
     */
    async oauthIdentity(identity, linkUserId) {
        try {
            const result = await this.db.transaction(async (repo) => {
                const existingId = await repo.oauthUser(identity.provider, identity.subject);
                if (existingId) {
                    if (linkUserId && existingId !== linkUserId)
                        throw new AppError(409, 'OAUTH_LINK_CONFLICT', 'La cuenta OAuth ya está vinculada a otro usuario.');
                    const user = await repo.findUserById(existingId, true);
                    this.active(user);
                    if (identity.emailVerified && !user.email_verified_at && (!identity.email || !user.email || identity.email === user.email)) {
                        await repo.markVerified(user.id);
                        await repo.invalidateUserTokens('verification', user.id);
                        user.email_verified_at = new Date();
                    }
                    if (this.env.REQUIRE_EMAIL_VERIFICATION && !user.email_verified_at) {
                        const verifyMail = user.email ? await this.emailToken(repo, user, 'verification') : null;
                        return { id: user.id, mail: verifyMail, pendingVerificationEmail: user.email };
                    }
                    return { id: user.id, mail: null, pendingVerificationEmail: null };
                }
                let user;
                let mail = null;
                let pendingVerificationEmail = null;
                if (linkUserId) {
                    user = await repo.findUserById(linkUserId, true);
                    this.active(user);
                    this.verified(user);
                }
                else {
                    if (!identity.email)
                        throw new AppError(422, 'OAUTH_EMAIL_REQUIRED', 'El proveedor no devolvió un email. Registrate y vinculá la cuenta desde una sesión autenticada.');
                    user = await repo.findUserByEmail(identity.email, true);
                    if (user) {
                        this.active(user);
                        // Protección anti-takeover: nunca auto-vincular ni verificar por un email no verificado
                        // por el proveedor o perteneciente a una cuenta local cuya propiedad aún no fue confirmada.
                        if (!identity.emailVerified || !user.email_verified_at) {
                            throw new AppError(
                                409,
                                'OAUTH_LINK_REQUIRED',
                                !identity.emailVerified
                                    ? 'Ya existe una cuenta registrada con este email y el proveedor no verificó tu casilla. Iniciá sesión con tu contraseña y vinculá este acceso desde tu perfil.'
                                    : 'Ya existe una cuenta pendiente de verificación con este email. Verificá tu correo o iniciá sesión con tu contraseña para vincular este acceso.',
                            );
                        }
                    }
                    else {
                        user = await repo.createUser({
                            email: identity.email,
                            first_name: identity.firstName,
                            last_name: identity.lastName,
                            password_hash: null,
                            email_verified_at: identity.emailVerified ? new Date() : null,
                        });
                        await repo.initializeUser(user.id, 'COMPRADOR');
                        if (!identity.emailVerified) {
                            mail = await this.emailToken(repo, user, 'verification');
                            pendingVerificationEmail = identity.email;
                        }
                    }
                }
                await repo.linkOAuth(user.id, identity.provider, identity.subject);
                return { id: user.id, mail, pendingVerificationEmail };
            });
            if (result.mail)
                this.mailer.enqueue(result.mail);
            if (this.env.REQUIRE_EMAIL_VERIFICATION && result.pendingVerificationEmail) {
                throw new AppError(
                    403,
                    'EMAIL_VERIFICATION_REQUIRED',
                    'Cuenta creada. Revisá tu email para verificar tu casilla antes de iniciar sesión.',
                    { email: result.pendingVerificationEmail },
                );
            }
            // Se valida el acceso vigente tras confirmar la transacción para respetar posibles bloqueos o verificación pendiente.
            await this.principal(result.id);
            return result.id;
        }
        catch (error) {
            if (isDuplicate(error))
                throw new AppError(409, 'OAUTH_LINK_CONFLICT', 'La cuenta o proveedor ya está vinculado. Volvé a iniciar el flujo.');
            throw error;
        }
    }
    oauthSession(id) {
        return this.db.transaction(async (repo) => {
            const user = await repo.findUserById(id, true);
            this.active(user);
            this.verified(user);
            if (typeof repo.recordLogin === 'function') {
                const recorded = await repo.recordLogin(user.id);
                user.last_login_at = recorded ?? new Date();
            }
            return this.issue(repo, user);
        });
    }
}
