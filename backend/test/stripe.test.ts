import Stripe from 'stripe';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orders, payments, refunds } from '../src/db/schema.js';
import { StripeProvider } from '../src/payments/stripe.js';
import { call, checkoutBody, close, db, makeShop, signUp, type Shop } from './helpers.js';

// Trois niveaux : signature avec la bibliothèque officielle, demandes contrôlées par stripe-mock (serveur officiel de Stripe),
// et parcours complet avec un faux envoi. Le vrai mode test de Stripe demande une clé : il n'est pas essayé ici.
const SECRET = 'whsec_secret_de_test';
const mock = process.env.STRIPE_MOCK_PORT;
const api = new Stripe('sk_test_123');
let s: Shop;
let provider: StripeProvider;
beforeAll(async () => {
  provider = new StripeProvider('sk_test_123', SECRET, mock ? { host: '127.0.0.1', port: Number(mock), protocol: 'http' } : {});
  s = await makeShop({ PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_WEBHOOK_SECRET: SECRET }, { payments: [provider] });
});
afterAll(async () => (await s.app.close(), await close()));

const event = (type: string, object: object, over: object = {}) => JSON.stringify({ id: `evt_${Math.random()}`, object: 'event', type, livemode: false, data: { object }, ...over });
const send = (payload: string, secret = SECRET) => s.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': api.webhooks.generateTestHeaderString({ payload, secret }) }, payload });

describe('Stripe en mode test', () => {
  it('paie une commande puis la rembourse, avec des notifications signées', async () => {
    const admin = await signUp(s.app, 'admin');
    const u = await signUp(s.app);
    let asked: { paymentId: string } | undefined;
    const real = { createCheckout: provider.createCheckout, refund: provider.refund };
    provider.createCheckout = async (c) => ((asked = c), { checkoutId: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
    provider.refund = async () => ({ reference: 're_1', done: false });
    try {
      const { id } = (await call(s.app, '/v1/orders', { cookie: u.cookie, body: { offer: 'deux-25000' } })).json.order;
      expect((await call(s.app, `/v1/orders/${id}/checkout`, { cookie: u.cookie, body: checkoutBody })).json.url).toContain('checkout.stripe.com');
      const session = { id: 'cs_test_1', object: 'checkout.session', payment_status: 'paid', payment_intent: 'pi_1', amount_total: 2800, currency: 'eur', metadata: { payment_id: asked!.paymentId } };
      const paid = event('checkout.session.completed', session);
      expect((await send(paid, 'whsec_autre')).statusCode).toBe(400);
      expect((await send(event('checkout.session.completed', { ...session, payment_status: 'unpaid' }))).json().outcome).toBe('ignore');
      expect((await send(event('checkout.session.completed', session, { livemode: true }))).json().outcome).toBe('refuse_reel');
      expect((await send(paid)).json().outcome).toBe('paye');
      expect((await send(paid)).json().outcome).toBe('deja_traite');
      const asked2 = await call(s.app, `/v1/admin/orders/${id}/refund`, { cookie: admin.cookie, body: { amountCents: 2800, reason: 'test' } });
      const refundId = asked2.json.refund.id;
      expect((await call(s.app, `/v1/admin/refunds/${refundId}/review`, { cookie: admin.cookie, body: { action: 'approve' } })).json.status).toBe('processing');
      const refund = { id: 're_1', object: 'refund', status: 'succeeded', amount: 2800, currency: 'eur', metadata: { refund_id: refundId } };
      expect((await send(event('refund.updated', refund))).json().outcome).toBe('rembourse');
      expect((await send(event('refund.updated', refund))).json().outcome).toBe('sans_effet');
      expect((await db.select().from(orders).where(eq(orders.id, id)))[0]!.status).toBe('refunded');
      expect((await db.select().from(payments).where(eq(payments.orderId, id)))[0]).toMatchObject({ status: 'refunded', reference: 'pi_1', provider: 'stripe', live: false });
      expect((await db.select().from(refunds).where(eq(refunds.id, refundId)))[0]!.status).toBe('succeeded');
    } finally {
      Object.assign(provider, real);
    }
  });

  it('n’a pas la fausse page de paiement et ignore un autre prestataire', async () => {
    expect((await call(s.app, '/v1/sandbox/pay/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await call(s.app, '/v1/webhooks/sandbox', { body: {} })).status).toBe(404);
  });

  it.runIf(mock)('envoie des demandes acceptées par stripe-mock', async () => {
    const c = await provider.createCheckout({ method: 'carte', paymentId: 'p1', orderId: 'o1', amountCents: 1300, currency: 'EUR', label: 'Challenge', email: 'a@exemple.fr', successUrl: 'https://exemple.fr/ok', cancelUrl: 'https://exemple.fr/non', expiresAt: new Date(Date.now() + 3_600_000) }).catch((e: Error) => e);
    // stripe-mock vérifie chaque champ, mais sa réponse type n'a pas toujours d'adresse de paiement.
    if (c instanceof Error) expect(c.message).toBe('Stripe n’a pas donné de page de paiement');
    else expect(c.checkoutId).toMatch(/^cs_/);
    await provider.expireCheckout('cs_test_1');
    expect((await provider.refund({ refundId: 'r1', reference: 'pi_1', amountCents: 500 })).reference).toMatch(/^re_/);
  });
});
