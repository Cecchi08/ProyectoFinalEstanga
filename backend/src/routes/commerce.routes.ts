import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requirePermission } from '../middlewares/auth.middleware.js';
import { validateRequest } from '../middlewares/validation.middleware.js';
import { PERMISSIONS as P } from '../utils/access.util.js';
import { CommerceController } from '../controllers/commerce.controller.ts';
import { CommerceService } from '../services/commerce.service.ts';
import { MysqlRateLimitStore } from '../utils/rate-limit-store.util.js';
import { emptySchema } from '../validators/management.schemas.ts';
import { createPromotionSchema, promotionValidationSchema, purchasePaymentSchema, purchaseSchema, updatePromotionSchema, validationSchema, withdrawSchema } from '../validators/commerce.schemas.ts';
import type { Database } from '../types/management.types.ts';

/**
 * Configura las rutas de compras, entradas QR, arrepentimiento y administración de promociones.
 */
export function commerceRoutes(database: Database, authenticate: RequestHandler, allowMemoryFallback = process.env.NODE_ENV !== 'production'): Router {
    const router = Router();
    const controller = new CommerceController(new CommerceService(database));
    router.use(['/purchases', '/tickets', '/promotions', '/admin/promotions'], authenticate, (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

    // Límite por usuario para validar códigos: evita fuerza bruta/adivinación de cupones. Se agrupa por user.id autenticado.
    const promotionLimiter = rateLimit({
        windowMs: 60_000,
        limit: 30,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        store: new MysqlRateLimitStore(database as never, 'promo', { allowMemoryFallback }),
        keyGenerator: req => `user:${req.user?.id ?? 'anonymous'}`,
        validate: { forwardedHeader: false, xForwardedForHeader: false, trustProxy: false },
        message: { success: false, error: { code: 'RATE_LIMITED', message: 'Demasiadas validaciones de código. Reintentá en un minuto.' } },
    });

    router.post('/promotions/validate', requirePermission(P.ticketsPurchase), promotionLimiter, validateRequest(promotionValidationSchema), controller.validatePromotion);

    // Administración CRUD de promociones (ADMIN vía orders.read_all o catalogs.manage)
    // Soportamos tanto verbos REST estándar como POST para compatibilidad total con HttpClient
    const handlePromotionsPost: RequestHandler = (req, res) => {
        if (!req.body || !req.body.code) {
            return void controller.listPromotions(req, res);
        }
        return validateRequest(createPromotionSchema)(req, res, () => void controller.createPromotion(req, res));
    };

    router.get('/admin/promotions', requirePermission(P.ordersReadAll, P.catalogsManage), controller.listPromotions);
    router.post('/admin/promotions/list', requirePermission(P.ordersReadAll, P.catalogsManage), controller.listPromotions);
    router.post('/admin/promotions/create', requirePermission(P.ordersReadAll, P.catalogsManage), validateRequest(createPromotionSchema), controller.createPromotion);
    router.post('/admin/promotions', requirePermission(P.ordersReadAll, P.catalogsManage), handlePromotionsPost);
    router.get('/admin/promotions/:id', requirePermission(P.ordersReadAll, P.catalogsManage), controller.getPromotion);
    router.post('/admin/promotions/:id', requirePermission(P.ordersReadAll, P.catalogsManage), controller.getPromotion);
    router.put('/admin/promotions/:id', requirePermission(P.ordersReadAll, P.catalogsManage), validateRequest(updatePromotionSchema), controller.updatePromotion);
    router.patch('/admin/promotions/:id', requirePermission(P.ordersReadAll, P.catalogsManage), validateRequest(updatePromotionSchema), controller.updatePromotion);
    router.post('/admin/promotions/:id/update', requirePermission(P.ordersReadAll, P.catalogsManage), validateRequest(updatePromotionSchema), controller.updatePromotion);
    router.delete('/admin/promotions/:id', requirePermission(P.ordersReadAll, P.catalogsManage), controller.deletePromotion);
    router.post('/admin/promotions/:id/delete', requirePermission(P.ordersReadAll, P.catalogsManage), controller.deletePromotion);

    // Todos los perfiles (incluidos invitados) conservan tickets.purchase; lectura y cancelación validan propiedad en el servicio.
    router.post('/purchases', requirePermission(P.ticketsPurchase), validateRequest(purchaseSchema), controller.create);
    router.get('/purchases/me', controller.list('purchases'));
    router.post('/purchases/me', controller.list('purchases'));
    router.get('/purchases/:id', controller.purchase);
    router.post('/purchases/:id', controller.purchase);
    router.post('/purchases/:id/confirm', validateRequest(purchasePaymentSchema), controller.transition('confirm'));
    router.post('/purchases/:id/cancel', validateRequest(emptySchema.default({})), controller.transition('cancel'));
    router.get('/tickets', controller.list('tickets'));
    router.post('/tickets', controller.list('tickets'));

    // Autorizado por concierto en el servicio: asignación en concert_staff para ese concierto o tickets.validate_all (ADMIN).
    router.post('/tickets/validate', validateRequest(validationSchema), controller.validate);
    router.post('/tickets/:id/withdraw', validateRequest(withdrawSchema), controller.withdrawTicket);
    router.get('/tickets/:id', controller.ticket);
    router.post('/tickets/:id', controller.ticket);
    return router;
}
