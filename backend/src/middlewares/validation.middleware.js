/** Valida `req.body` usando el esquema Zod indicado y reemplaza el cuerpo por su versión saneada. */
export function validateRequest(schema) {
    return (req, _res, next) => { req.body = schema.parse(req.body); next(); };
}
