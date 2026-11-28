import { oauthCallbackSchema, oauthStartSchema, providerSchema } from '../validators/auth.schemas.js';
import { AppError, unauthorized } from '../utils/app-error.util.js';

/** Códigos de error recuperables que deben redirigirse al cliente web/móvil durante el callback navegador. */
const REDIRECTABLE_OAUTH_ERRORS = new Set([
    'OAUTH_DENIED',
    'OAUTH_STATE_INVALID',
    'OAUTH_LINK_REQUIRED',
    'OAUTH_LINK_CONFLICT',
    'OAUTH_EMAIL_REQUIRED',
    'EMAIL_VERIFICATION_REQUIRED',
    'OAUTH_PROVIDER_ERROR',
    'OAUTH_PROFILE_INVALID',
    'OAUTH_PROVIDER_MISMATCH',
    'OAUTH_NOT_CONFIGURED',
    'UNAUTHORIZED',
]);

/**
 * Extrae una cookie puntual de la cabecera HTTP `Cookie`.
 * @param {string | undefined} header Valor crudo de `req.headers.cookie`.
 * @param {string} name Nombre exacto de la cookie.
 * @returns {string} Valor decodificado o cadena vacía.
 */
function readCookie(header, name) {
    if (!header) return '';
    const prefix = `${name}=`;
    const match = header.split(';').map(v => v.trim()).find(v => v.startsWith(prefix));
    return match ? decodeURIComponent(match.slice(prefix.length)) : '';
}

/**
 * Controlador HTTP para el flujo de autenticación OAuth 2.0 (Google, GitHub y Facebook).
 * Configura cookies `HttpOnly` anti-CSRF y redirige errores recuperables hacia la interfaz
 * del frontend en lugar de exponer JSON crudo al usuario final en el navegador.
 */
export class OAuthController {
    oauth;
    env;
    cookie;

    /**
     * @param {import('../services/oauth.service.js').OAuthService} oauth Servicio OAuth.
     * @param {Record<string, any>} env Variables de entorno validadas.
     */
    constructor(oauth, env) {
        this.oauth = oauth;
        this.env = env;
        const isProduction = env.NODE_ENV === 'production';
        this.cookie = {
            httpOnly: true,
            secure: isProduction,
            sameSite: isProduction ? 'none' : 'lax',
            path: '/',
            maxAge: 600000,
        };
    }

    /**
     * Inicia el flujo OAuth en navegador (`GET` o `POST`) y redirige al proveedor externo.
     * @param {import('express').Request} req
     * @param {import('express').Response} res
     */
    start = async (req, res) => {
        const provider = providerSchema.parse(req.params.provider);
        const input = oauthStartSchema.parse(req.query);
        const flow = await this.oauth.start(provider, input.mode, input.codeChallenge);
        res.cookie(`venti_oauth_${provider}`, flow.browser, this.cookie);
        res.cookie(`venti_oauth_mode_${provider}`, input.mode, this.cookie);
        if (flow.signedFlow) {
            res.cookie(`venti_oauth_flow_${provider}`, encodeURIComponent(flow.signedFlow), this.cookie);
        }
        res.redirect(302, flow.url);
    };

    /**
     * Inicia la vinculación de un proveedor OAuth desde una sesión ya autenticada.
     * @param {import('express').Request} req
     * @param {import('express').Response} res
     */
    link = async (req, res) => {
        if (!req.user)
            throw unauthorized();
        const provider = providerSchema.parse(req.params.provider);
        const input = oauthStartSchema.parse(req.body);
        const flow = await this.oauth.start(provider, input.mode, input.codeChallenge, req.user.id);
        res.cookie(`venti_oauth_${provider}`, flow.browser, this.cookie);
        res.cookie(`venti_oauth_mode_${provider}`, input.mode, this.cookie);
        if (flow.signedFlow) {
            res.cookie(`venti_oauth_flow_${provider}`, encodeURIComponent(flow.signedFlow), this.cookie);
        }
        res.json({ success: true, data: { authorizationUrl: flow.url } });
    };

    /**
     * Recibe la redirección del proveedor OAuth, valida `state` y cookies anti-CSRF, y redirige
     * al cliente web/móvil tanto ante éxito como ante errores recuperables en navegación estándar.
     * @param {import('express').Request} req
     * @param {import('express').Response} res
     */
    callback = async (req, res) => {
        const provider = providerSchema.parse(req.params.provider);
        const cookieName = `venti_oauth_${provider}`;
        const modeCookieName = `venti_oauth_mode_${provider}`;
        const flowCookieName = `venti_oauth_flow_${provider}`;
        const rawCookie = req.headers?.cookie;
        const browser = readCookie(rawCookie, cookieName);
        const modeHint = readCookie(rawCookie, modeCookieName);
        const signedFlowCookie = readCookie(rawCookie, flowCookieName);

        res.clearCookie(cookieName, { ...this.cookie, maxAge: undefined });
        res.clearCookie(modeCookieName, { ...this.cookie, maxAge: undefined });
        res.clearCookie(flowCookieName, { ...this.cookie, maxAge: undefined });

        const targetBase = modeHint === 'mobile'
            ? this.env?.APP_DEEP_LINK
            : this.env?.WEB_OAUTH_REDIRECT_URL;
        const isBrowserNavigation = Boolean(targetBase) && (req.method === 'GET' || modeHint === 'web' || modeHint === 'mobile');

        try {
            const parsedQuery = oauthCallbackSchema.safeParse(req.query);
            if (!parsedQuery.success) {
                throw new AppError(400, 'OAUTH_STATE_INVALID', 'La respuesta del proveedor OAuth fue inválida o incompleta.');
            }
            const input = parsedQuery.data;
            const result = await this.oauth.callback(provider, input.state, browser, input.code, input.error, {
                errorCode: input.error_code,
                errorDescription: input.error_description,
                errorReason: input.error_reason,
                signedFlowCookie,
            });
            if (result.redirect) {
                res.redirect(302, result.redirect);
                return;
            }
            res.json({ success: true, data: result.session });
        }
        catch (err) {
            if (isBrowserNavigation && err instanceof AppError && REDIRECTABLE_OAUTH_ERRORS.has(err.code)) {
                const redirectUrl = new URL(targetBase);
                redirectUrl.searchParams.set('error', err.code);
                redirectUrl.searchParams.set('message', err.message);
                redirectUrl.searchParams.set('provider', provider);
                if (err.details && typeof err.details === 'object' && 'email' in err.details && typeof err.details.email === 'string') {
                    redirectUrl.searchParams.set('email', err.details.email);
                }
                res.redirect(302, redirectUrl.toString());
                return;
            }
            throw err;
        }
    };

    /**
     * Completa el inicio de sesión intercambiando el código handoff temporal + `codeVerifier` PKCE.
     * @param {import('express').Request} req
     * @param {import('express').Response} res
     */
    exchange = async (req, res) => {
        res.json({ success: true, data: await this.oauth.exchange(req.body.code, req.body.codeVerifier) });
    };
}
