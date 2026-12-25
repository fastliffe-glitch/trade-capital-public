/** Moyens de payer proposés au client. */
export const methods = ['carte', 'paypal', 'crypto'] as const;
export type Method = (typeof methods)[number];

/** Notification du prestataire, ramenée à une forme commune. */
export interface PaymentEvent {
  id: string;
  type: string;
  live: boolean;
  kind: 'paid' | 'partial' | 'failed' | 'expired' | 'refunded' | 'refund_failed' | 'disputed' | 'ignored';
  paymentId?: string | undefined;
  checkoutId?: string | undefined;
  reference?: string | undefined;
  refundId?: string | undefined;
  amountCents?: number | undefined;
  currency?: string | undefined;
}
export interface CheckoutInput {
  paymentId: string;
  orderId: string;
  method: Method;
  amountCents: number;
  currency: string;
  label: string;
  email: string;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
}
export interface PaymentProvider {
  readonly name: 'sandbox' | 'stripe' | 'nowpayments';
  readonly methods: readonly Method[];
  /** Vrai si le prestataire ne sait pas rembourser seul : l'équipe rembourse, puis note la référence. */
  readonly manualRefund?: boolean;
  createCheckout(c: CheckoutInput): Promise<{ checkoutId: string; url: string }>;
  expireCheckout(checkoutId: string): Promise<void>;
  refund(r: { refundId: string; reference: string; amountCents: number }): Promise<{ reference: string; done: boolean }>;
  /** Vérifie la signature et lit la notification. Lance une erreur si la signature est fausse ou trop vieille. */
  readEvent(body: Buffer, signature: string | undefined): PaymentEvent;
  readonly signatureHeader: string;
}
export class BadSignature extends Error {}

export const providerFor = (list: PaymentProvider[], method: Method) => list.find((p) => p.methods.includes(method));
export const providerNamed = (list: PaymentProvider[], name: string) => list.find((p) => p.name === name);
