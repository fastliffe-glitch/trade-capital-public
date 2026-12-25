import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { NowPaymentsProvider } from './payments/nowpayments.js';
import { methods, type PaymentProvider } from './payments/provider.js';
import { SandboxProvider } from './payments/sandbox.js';
import { StripeProvider } from './payments/stripe.js';
import { SimulatedMarket } from './trading/market.js';
import { TradeLocker } from './trading/tradelocker.js';

/** Services partagés par l'API et par le worker. */
export interface Context {
  db: Db;
  config: Config;
  market: SimulatedMarket;
  /** Vide si aucun paiement n'est configuré. Chaque moyen de payer va au premier prestataire qui le propose. */
  payments: PaymentProvider[];
  tradelocker: TradeLocker | null;
  now: () => number;
}

function providers(c: Config): PaymentProvider[] {
  const crypto = c.NOWPAYMENTS_API_KEY ? [new NowPaymentsProvider({ url: c.NOWPAYMENTS_URL, apiKey: c.NOWPAYMENTS_API_KEY, ipnSecret: c.NOWPAYMENTS_IPN_SECRET!, publicUrl: c.PUBLIC_URL })] : [];
  if (c.PAYMENT_PROVIDER === 'stripe') return [new StripeProvider(c.STRIPE_SECRET_KEY!, c.STRIPE_WEBHOOK_SECRET!), ...crypto];
  if (c.PAYMENT_PROVIDER === 'sandbox') return [...crypto, new SandboxProvider(c, crypto.length ? methods.filter((m) => m !== 'crypto') : methods)];
  return crypto;
}

export function createContext(config: Config, db: Db): Context {
  const c = config;
  return {
    db,
    config,
    market: new SimulatedMarket(c.SIMULATOR_SEED),
    payments: providers(c),
    tradelocker: c.TRADELOCKER_EMAIL && c.TRADELOCKER_PASSWORD && c.TRADELOCKER_SERVER ? new TradeLocker({ baseUrl: c.TRADELOCKER_URL, email: c.TRADELOCKER_EMAIL, password: c.TRADELOCKER_PASSWORD, server: c.TRADELOCKER_SERVER, developerKey: c.TRADELOCKER_DEVELOPER_KEY }) : null,
    now: Date.now,
  };
}
