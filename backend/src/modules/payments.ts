import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Context } from '../context.js';
import { orders, payments } from '../db/schema.js';
import { AppError, notFound, parse } from '../errors.js';
import { BadSignature, providerNamed } from '../payments/provider.js';
import { SandboxProvider } from '../payments/sandbox.js';
import { handlePaymentEvent } from '../services/orders.js';
import { idParam } from './accounts.js';

const names = { carte: 'carte bancaire', paypal: 'PayPal', crypto: 'cryptomonnaie' };
const page = (title: string, body: string) => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;background:#f4f5f7;color:#0b0c0e;font:500 16px/1.5 Poppins,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:20px;box-sizing:border-box}main{background:#fff;border-radius:18px;padding:32px;max-width:420px;width:100%;box-sizing:border-box}p{color:#46505c}h1{font-size:26px;margin:0 0 8px}b.t{display:inline-block;background:#ffe7a3;border-radius:8px;padding:4px 10px;font-size:14px}button{width:100%;min-height:52px;border-radius:12px;border:1px solid #0b0c0e;background:#0b0c0e;color:#fff;font:600 16px Poppins,system-ui,sans-serif;margin-top:12px;cursor:pointer}button.o{background:#fff;color:#0b0c0e}</style></head><body><main>${body}</main></body></html>`;

export function paymentRoutes(app: FastifyInstance, ctx: Context) {
  const sandbox = ctx.payments.find((p) => p instanceof SandboxProvider);

  // Bloc séparé : la signature se vérifie sur le corps exact reçu, avant toute lecture du JSON.
  void app.register(async (hook) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    hook.post('/v1/webhooks/:provider', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req) => {
      const name = (req.params as { provider: string }).provider;
      const provider = providerNamed(ctx.payments, name);
      if (!provider) throw notFound();
      let event;
      try {
        event = provider.readEvent(req.body as Buffer, req.headers[provider.signatureHeader] as string | undefined);
      } catch (e) {
        if (e instanceof BadSignature) throw new AppError(400, 'signature_invalide', 'Signature invalide.');
        throw e;
      }
      const outcome = await handlePaymentEvent(ctx, provider.name, event);
      req.log.info({ type: event.type, outcome }, 'Notification de paiement');
      return { received: true, outcome };
    });
  });

  if (!sandbox) return;
  sandbox.deliver = async (body, signature) => {
    const r = await app.inject({ method: 'POST', url: '/v1/webhooks/sandbox', headers: { 'content-type': 'application/json', [sandbox.signatureHeader]: signature }, payload: body });
    if (r.statusCode !== 200) throw new Error(`Notification refusée : ${r.statusCode}`);
  };

  const find = async (id: string) => {
    const [r] = await ctx.db.select({ p: payments, o: orders }).from(payments).innerJoin(orders, eq(orders.id, payments.orderId)).where(eq(payments.id, id));
    if (!r || r.p.provider !== 'sandbox') throw notFound();
    return r;
  };
  // La page n'exécute aucun script. Le formulaire ne peut partir que vers cette même adresse.
  // referrer-policy : avec no-referrer, le navigateur envoie « Origin: null » et le contrôle d'origine refuse le formulaire.
  const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'", 'referrer-policy': 'same-origin' };
  app.get('/v1/sandbox/pay/:id', async (req, reply) => {
    const { p } = await find(parse(idParam, req.params).id);
    if (p.status !== 'created') return reply.headers(headers).send(page('Paiement terminé', '<h1>Cette page est terminée</h1><p>Retournez dans votre espace.</p>'));
    const amount = (p.amountCents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 });
    return reply.headers(headers).send(page('Paiement de test', `<b class="t">TEST, aucun argent réel</b><h1 style="margin-top:16px">${amount} €</h1><p>Moyen choisi : ${names[p.method]}.</p><p>Ceci est un bac à sable interne. Aucune information de paiement n'est demandée et rien n'est débité.</p><form method="post"><button name="resultat" value="ok">Simuler un paiement réussi</button><button class="o" name="resultat" value="echec">Simuler un paiement refusé</button><button class="o" name="resultat" value="annuler">Annuler</button></form>`));
  });
  void app.register(async (form) => {
    form.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
    form.post('/v1/sandbox/pay/:id', async (req, reply) => {
      const { p, o } = await find(parse(idParam, req.params).id);
      const { resultat } = parse(z.strictObject({ resultat: z.enum(['ok', 'echec', 'annuler']) }), req.body);
      const back = `${ctx.config.PUBLIC_URL}/espace.html#/`;
      if (resultat !== 'annuler') await sandbox.send({ type: `bac.${resultat}`, kind: resultat === 'ok' ? 'paid' : 'failed', paymentId: p.id, checkoutId: p.checkoutId ?? `bac_${p.id}`, reference: `bac_pay_${p.id}`, amountCents: p.amountCents, currency: p.currency });
      return reply.redirect(resultat === 'ok' ? `${back}paiement/${o.id}` : `${back}commande/${o.id}`, 303);
    });
  });
}
