import Stripe from 'stripe';
import { BadSignature, type CheckoutInput, type PaymentEvent, type PaymentProvider } from './provider.js';

/** Stripe en mode test seulement. La clé est contrôlée dans config.ts, et chaque notification réelle est refusée. */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe';
  readonly methods = ['carte'] as const;
  readonly signatureHeader = 'stripe-signature';
  private readonly stripe: Stripe;
  constructor(key: string, private readonly webhookSecret: string, options: Stripe.StripeConfig = {}) {
    this.stripe = new Stripe(key, { maxNetworkRetries: 2, timeout: 15_000, telemetry: false, ...options });
  }

  async createCheckout(c: CheckoutInput) {
    const metadata = { payment_id: c.paymentId, order_id: c.orderId };
    const s = await this.stripe.checkout.sessions.create(
      {
        mode: 'payment',
        allowed_payment_method_types: ['card'],
        locale: 'fr',
        customer_email: c.email,
        client_reference_id: c.orderId,
        line_items: [{ quantity: 1, price_data: { currency: c.currency.toLowerCase(), unit_amount: c.amountCents, product_data: { name: c.label } } }],
        metadata,
        payment_intent_data: { metadata },
        success_url: c.successUrl,
        cancel_url: c.cancelUrl,
        expires_at: Math.floor(c.expiresAt.getTime() / 1000),
      },
      { idempotencyKey: `checkout-${c.paymentId}` },
    );
    if (!s.url) throw new Error('Stripe n’a pas donné de page de paiement');
    return { checkoutId: s.id, url: s.url };
  }
  async expireCheckout(id: string) {
    await this.stripe.checkout.sessions.expire(id);
  }
  async refund(r: { refundId: string; reference: string; amountCents: number }) {
    const x = await this.stripe.refunds.create({ payment_intent: r.reference, amount: r.amountCents, metadata: { refund_id: r.refundId } }, { idempotencyKey: `refund-${r.refundId}` });
    return { reference: x.id, done: x.status === 'succeeded' };
  }
  readEvent(body: Buffer, signature: string | undefined): PaymentEvent {
    let e: Stripe.Event;
    try {
      e = this.stripe.webhooks.constructEvent(body, signature ?? '', this.webhookSecret);
    } catch {
      throw new BadSignature();
    }
    const base = { id: e.id, type: e.type, live: e.livemode };
    const idOf = (v: string | { id: string } | null) => (typeof v === 'string' ? v : v?.id);
    switch (e.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const s = e.data.object;
        // Un paiement différé, comme un prélèvement, est « completed » avant d'être payé.
        return { ...base, kind: s.payment_status === 'paid' ? 'paid' : 'ignored', paymentId: s.metadata?.payment_id, checkoutId: s.id, reference: idOf(s.payment_intent), amountCents: s.amount_total ?? undefined, currency: s.currency?.toUpperCase() };
      }
      case 'checkout.session.async_payment_failed':
        return { ...base, kind: 'failed', paymentId: e.data.object.metadata?.payment_id, checkoutId: e.data.object.id };
      case 'checkout.session.expired':
        return { ...base, kind: 'expired', paymentId: e.data.object.metadata?.payment_id, checkoutId: e.data.object.id };
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed': {
        const r = e.data.object;
        return { ...base, kind: r.status === 'succeeded' ? 'refunded' : r.status === 'failed' || r.status === 'canceled' ? 'refund_failed' : 'ignored', refundId: r.metadata?.refund_id, reference: r.id, amountCents: r.amount, currency: r.currency.toUpperCase() };
      }
      case 'charge.dispute.created':
        return { ...base, kind: 'disputed', reference: idOf(e.data.object.payment_intent) };
      default:
        return { ...base, kind: 'ignored' };
    }
  }
}
