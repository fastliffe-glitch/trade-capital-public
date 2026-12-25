import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadSignature, type CheckoutInput, type PaymentEvent, type PaymentProvider } from './provider.js';

/** Trie les clés à tous les niveaux : NOWPayments signe le JSON dans cet ordre. */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);

const kinds: Record<string, PaymentEvent['kind']> = { finished: 'paid', partially_paid: 'partial', failed: 'failed', expired: 'expired' };

/**
 * NOWPayments en bac à sable seulement : config.ts n'accepte que leur serveur de test, donc aucune crypto réelle ne circule.
 * Écrit d'après leur documentation. L'essai avec un vrai compte de test reste à faire.
 */
export class NowPaymentsProvider implements PaymentProvider {
  readonly name = 'nowpayments';
  readonly methods = ['crypto'] as const;
  readonly manualRefund = true;
  readonly signatureHeader = 'x-nowpayments-sig';
  constructor(private readonly o: { url: string; apiKey: string; ipnSecret: string; publicUrl: string }) {}

  async createCheckout(c: CheckoutInput) {
    const res = await fetch(`${this.o.url}/invoice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.o.apiKey },
      // Le numéro de paiement sert de numéro de commande : il revient dans chaque notification.
      body: JSON.stringify({ price_amount: c.amountCents / 100, price_currency: c.currency.toLowerCase(), order_id: c.paymentId, order_description: c.label, ipn_callback_url: `${this.o.publicUrl}/v1/webhooks/nowpayments`, success_url: c.successUrl, cancel_url: c.cancelUrl }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`NOWPayments a répondu ${res.status}`);
    const r = (await res.json()) as { id?: string | number; invoice_url?: string };
    if (!r.id || !r.invoice_url || new URL(r.invoice_url).protocol !== 'https:') throw new Error('NOWPayments n’a pas donné de page de paiement');
    return { checkoutId: String(r.id), url: r.invoice_url };
  }
  /** Une page NOWPayments ne se ferme pas à distance. Un paiement tardif est signalé à l'équipe et ne livre rien. */
  async expireCheckout() {}
  async refund(): Promise<never> {
    throw new Error('Remboursement à faire à la main');
  }
  readEvent(body: Buffer, signature: string | undefined): PaymentEvent {
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new BadSignature();
    }
    if (!/^[0-9a-f]{128}$/i.test(signature ?? '')) throw new BadSignature();
    const expected = createHmac('sha512', this.o.ipnSecret).update(JSON.stringify(sorted(b))).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature!, 'hex'))) throw new BadSignature();
    const status = String(b.payment_status);
    const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);
    const order = text(b.order_id);
    return {
      // Pas de numéro d'événement chez eux : un paiement passe une seule fois par chaque état.
      id: `${text(b.payment_id)}:${status}`,
      type: status,
      live: false,
      kind: kinds[status] ?? 'ignored',
      paymentId: order && /^[0-9a-f-]{36}$/.test(order) ? order : undefined,
      checkoutId: text(b.invoice_id),
      reference: text(b.payment_id),
      amountCents: Math.round(Number(b.price_amount) * 100),
      currency: text(b.price_currency)?.toUpperCase(),
    };
  }
}
