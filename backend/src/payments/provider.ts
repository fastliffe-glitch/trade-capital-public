/** Notification du prestataire, ramenée à une forme commune. */
export interface PaymentEvent {
  id: string;
  type: string;
  live: boolean;
  kind: 'paid' | 'failed' | 'expired' | 'refunded' | 'refund_failed' | 'disputed' | 'ignored';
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
  amountCents: number;
  currency: string;
  label: string;
  email: string;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
}
export interface PaymentProvider {
  readonly name: 'sandbox' | 'stripe';
  createCheckout(c: CheckoutInput): Promise<{ checkoutId: string; url: string }>;
  expireCheckout(checkoutId: string): Promise<void>;
  refund(r: { refundId: string; reference: string; amountCents: number }): Promise<{ reference: string; done: boolean }>;
  /** Vérifie la signature et lit la notification. Lance une erreur si la signature est fausse ou trop vieille. */
  readEvent(body: Buffer, signature: string | undefined): PaymentEvent;
  readonly signatureHeader: string;
}
export class BadSignature extends Error {}
