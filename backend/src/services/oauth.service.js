import { oauthConfig } from '../config/oauth.config.js';
import { AppError } from '../utils/app-error.util.js';
import { equalSecret, hashToken, pkceChallenge, randomToken } from '../utils/token.util.js';
import { OAuthEphemeralStore, signStatelessPayload, verifyStatelessPayload } from '../utils/oauth-store.util.js';

/**
 * Servicio orquestador de autenticación externa (Google, GitHub y Facebook).
 * Gestiona el inicio PKCE/state, validación CSRF/callback e intercambio de código temporal.
 * En entorno productivo utiliza persistencia compartida en MySQL (`oauth_ephemeral_tokens`) para
 * operar de forma segura entre múltiples instancias serverless (Vercel).
 */
export class OAuthService {
    env;
    auth;
    client;
    flows;
    handoffs;

    /**
     * @param {Record<string, any>} env Configuración validada de entorno.
     * @param {import('./auth.service.js').AuthService} auth Servicio principal de autenticación.
     * @param {import('./oauth-provider.service.js').HttpOAuthProviderClient} client Cliente HTTP de proveedores OAuth.
     * @param {import('../config/db.config.js').MysqlDatabase | null} [database] Conexión MySQL compartida opcional.
     */
    constructor(env, auth, client, database = null) {
        this.env = env;
        this.auth = auth;
        this.client = client;
        const allowMemoryFallback = env?.NODE_ENV !== 'production' || String(env?.ALLOW_INMEMORY_SECURITY_FALLBACK ?? '').toLowerCase() === 'true';
        this.flows = new OAuthEphemeralStore(database, 'FLOW', 600000, { allowMemoryFallback });
        this.handoffs = new OAuthEphemeralStore(database, 'HANDOFF', 600000, { allowMemoryFallback });
    }

    /**
     * Inicia un flujo de autorización OAuth y construye la URL hacia el proveedor.
     * @param {'google' | 'github' | 'facebook'} provider Proveedor seleccionado.
     * @param {'web' | 'mobile'} mode Modo de retorno del cliente.
     * @param {string} [codeChallenge] Desafío PKCE S256 generado por el frontend.
     * @param {string} [linkUserId] Usuario autenticado cuando vincula una cuenta externa.
     * @returns {Promise<{ url: string, browser: string, signedFlow: string | null }>} URL externa y credenciales CSRF temporales.
     */
    async start(provider, mode, codeChallenge, linkUserId) {
        const config = oauthConfig(this.env, provider);
        if (mode === 'mobile' && !codeChallenge)
            throw new AppError(422, 'PKCE_REQUIRED', 'Se requiere codeChallenge S256.');
        const browser = randomToken();
        const verifier = randomToken();
        const flowPayload = {
            provider,
            mode,
            browserHash: hashToken(browser),
            verifier,
            codeChallenge,
            linkUserId,
        };
        const state = await this.flows.put(flowPayload);
        const signedFlow = this.env?.JWT_ACCESS_SECRET
            ? signStatelessPayload(
                { ...flowPayload, stateHash: hashToken(state), exp: Date.now() + 600000 },
                this.env.JWT_ACCESS_SECRET,
            )
            : null;
        const url = new URL(config.authorize);
        const params = {
            client_id: config.clientId,
            redirect_uri: config.callback,
            response_type: 'code',
            state,
        };
        if (provider === 'facebook' && config.configId) {
            // Facebook Login for Business: los permisos se definen en la configuración (config_id) y no deben mezclarse con scope.
            params.config_id = config.configId;
        }
        else if (config.scope) {
            params.scope = config.scope;
        }
        for (const [key, value] of Object.entries(params))
            url.searchParams.set(key, value);
        if (provider === 'google') {
            // Parámetro oficial de Google OAuth 2.0 para mostrar siempre el selector de cuentas.
            url.searchParams.set('prompt', 'select_account');
        }
        else if (provider === 'facebook') {
            // Parámetro oficial de Meta/Facebook Login para solicitar reautenticación antes de continuar.
            url.searchParams.set('auth_type', 'reauthenticate');
        }
        // GitHub OAuth Apps no soporta prompt=select_account ni re-consentimiento forzado; la confirmación explícita se realiza en Venti.
        if (provider !== 'facebook') {
            url.searchParams.set('code_challenge', pkceChallenge(verifier));
            url.searchParams.set('code_challenge_method', 'S256');
        }
        return { url: url.toString(), browser, signedFlow };
    }

    /**
     * Valida el retorno del proveedor externo, resuelve identidad y genera el código de intercambio
     * o la sesión directa según corresponda al flujo.
     * @param {'google' | 'github' | 'facebook'} provider Proveedor OAuth.
     * @param {string | undefined} state Estado anti-CSRF emitido en `/start`.
     * @param {string} browser Token de cookie `HttpOnly` del navegador.
     * @param {string | undefined} code Código de autorización del proveedor.
     * @param {string | undefined} error Código de error devuelto por el proveedor.
     * @param {{ errorCode?: string, errorDescription?: string, errorReason?: string, signedFlowCookie?: string }} [errorMeta] Metadatos adicionales.
     * @returns {Promise<{ redirect?: string, session?: unknown }>} URL de redirección al cliente o sesión emitida.
     */
    async callback(provider, state, browser, code, error, errorMeta = undefined) {
        const acceptsFlow = (f) => Boolean(f) && f.provider === provider && typeof f.browserHash === 'string' && equalSecret(f.browserHash, hashToken(browser));
        let flow = state ? await this.flows.take(state, acceptsFlow) : null;

        // Respaldo cross-instance únicamente en modo compatible explícito o pruebas unitarias sin BD; en producción nunca degrada a cookie sin consumo único.
        if (!flow && errorMeta?.signedFlowCookie && this.env?.JWT_ACCESS_SECRET && (!this.flows.db || (this.flows.warnedMissingTable && this.flows.allowMemoryFallback))) {
            const candidate = verifyStatelessPayload(errorMeta.signedFlowCookie, this.env.JWT_ACCESS_SECRET);
            if (
                candidate &&
                typeof candidate.stateHash === 'string' &&
                (!state || equalSecret(candidate.stateHash, hashToken(state))) &&
                acceptsFlow(candidate)
            ) {
                flow = candidate;
            }
        }

        if (!flow) {
            if (error) {
                const parts = [error, errorMeta?.errorCode, errorMeta?.errorReason, errorMeta?.errorDescription].filter(Boolean);
                console.warn(`[OAUTH_CALLBACK_ERROR] provider=${provider} detail=${parts.join(' | ')}`);
                throw new AppError(400, 'OAUTH_DENIED', 'Autorización OAuth cancelada.');
            }
            throw new AppError(400, 'OAUTH_STATE_INVALID', 'Estado OAuth inválido, vencido o usado.');
        }

        if (error || !code) {
            const parts = [error ?? 'missing_code', errorMeta?.errorCode, errorMeta?.errorReason, errorMeta?.errorDescription].filter(Boolean);
            console.warn(`[OAUTH_CALLBACK_ERROR] provider=${provider} detail=${parts.join(' | ')}`);
            throw new AppError(400, 'OAUTH_DENIED', 'Autorización OAuth cancelada.');
        }

        const identity = await this.client.identity(provider, code, flow.verifier);
        if (identity.provider !== provider)
            throw new AppError(401, 'OAUTH_PROVIDER_MISMATCH', 'Proveedor inválido.');
        const userId = await this.auth.oauthIdentity(identity, flow.linkUserId);
        if (flow.codeChallenge) {
            const handoff = await this.handoffs.put({ userId, challenge: flow.codeChallenge });
            const url = new URL(flow.mode === 'mobile' ? this.env.APP_DEEP_LINK : this.env.WEB_OAUTH_REDIRECT_URL);
            url.searchParams.set('code', handoff);
            return { redirect: url.toString() };
        }
        return { session: await this.auth.oauthSession(userId) };
    }

    /**
     * Intercambia un código de handoff temporal (un solo uso) validando el `codeVerifier` PKCE.
     * @param {string} code Código temporal de 64 hex recibido tras el callback.
     * @param {string} verifier Verificador PKCE generado originalmente en el cliente.
     * @returns {Promise<unknown>} Sesión completa de Venti (access + refresh token).
     */
    async exchange(code, verifier) {
        const handoff = await this.handoffs.take(code, h => equalSecret(h.challenge, pkceChallenge(verifier)));
        if (!handoff)
            throw new AppError(401, 'OAUTH_EXCHANGE_INVALID', 'Código OAuth inválido, vencido o usado.');
        return this.auth.oauthSession(handoff.userId);
    }
}
