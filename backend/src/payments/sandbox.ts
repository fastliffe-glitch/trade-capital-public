import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Config } from '../config.js';
import { deriveKey } from '../security/crypto.js';
import { BadSignature, methods as everyMethod, type CheckoutInput, type Method, type PaymentEvent, type PaymentProvider } from './provider.js';

/**
 * Bac à sable interne : une fausse page de paiement, pour essayer tout le parcours sans clé Stripe.
 * Aucune carte, aucun argent. Interdit en production par config.ts.
 * Il passe par la même route signée que Stripe : aucune commande n'est payée autrement.
 */
export class SandboxProvider implements PaymentProvider {
  readonly name = 'sandbox';
  readonly signatureHeader = 'x-sandbox-signature';
  private readonly key: Buffer;
  /** Branché par l'application : envoie la notification à notre propre route. */
  deliver: (body: string, signature: string) => Promise<void> = async () => {
    throw new Error('Bac à sable non branché');
  };
  constructor(
    private readonly config: Config,
    readonly methods: readonly Method[] = everyMethod,
  ) {
    this.key = deriveKey(config.APP_SECRETS[0]!, 'sandbox-webhook');
  }
  async createCheckout(c: CheckoutInput) {
    const checkoutId = `bac_${c.paymentId}`;
    return { checkoutId, url: `${this.config.PUBLIC_URL}/v1/sandbox/pay/${c.paymentId}` };
  }
  async expireCheckout() {}
  async refund(r: { refundId: string; reference: string; amountCents: number }) {
    return { reference: `bac_remb_${r.refundId}`, done: true };
  }
  async send(event: Omit<PaymentEvent, 'id' | 'live'>, id = `bac_evt_${randomUUID()}`) {
    const body = JSON.stringify({ ...event, id, live: false });
    await this.deliver(body, this.sign(body));
  }
  sign(body: string, at = Date.now()) {
    const t = Math.floor(at / 1000);
    return `t=${t},v1=${createHmac('sha256', this.key).update(`${t}.${body}`).digest('hex')}`;
  }
  readEvent(body: Buffer, signature: string | undefined): PaymentEvent {
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature ?? '');
    if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 300) throw new BadSignature();
    const expected = createHmac('sha256', this.key).update(`${m[1]}.`).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(m[2]!, 'hex'))) throw new BadSignature();
    return JSON.parse(body.toString('utf8')) as PaymentEvent;
  }
}
