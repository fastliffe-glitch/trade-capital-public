import { AppError, forbidden, unauthorized } from '../errors.js';
import { cookieName, readSession } from './sessions.js';
export function registerGuard(app, db, config) {
    const allowed = new Set(config.CORS_ORIGINS);
    app.decorateRequest('user', null);
    // Protection CSRF : une requête qui modifie des données doit venir d'un site autorisé.
    app.addHook('onRequest', async (req) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method))
            return;
        const origin = req.headers.origin;
        if (origin ? !allowed.has(origin) : req.cookies[cookieName(config)] !== undefined)
            throw new AppError(403, 'origine_refusee', "Cette demande vient d'un site non autorisé.");
    });
    const signedIn = async (req) => {
        req.user = await readSession(db, config, req.cookies[cookieName(config)]);
        if (!req.user)
            throw unauthorized();
    };
    const allow = (...roles) => [
        signedIn,
        async (req) => {
            if (!roles.includes(me(req).role))
                throw forbidden();
        },
    ];
    return { signedIn, allow };
}
export function me(req) {
    if (!req.user)
        throw unauthorized();
    return req.user;
}
