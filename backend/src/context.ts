import type { Config } from './config.js';
import type { Db } from './db/client.js';
import type { PaymentProvider } from './payments/provider.js';
import { SandboxProvider } from './payments/sandbox.js';
import { StripeProvider } from './payments/stripe.js';
import { SimulatedMarket } from './trading/market.js';
import { TradeLocker } from './trading/tradelocker.js';

/** Services partagés par l'API et par le worker. */
export interface Context {
  db: Db;
  config: Config;
  market: SimulatedMarket;
  payments: PaymentProvider | null;
  tradelocker: TradeLocker | null;
  now: () => number;
}

export function createContext(config: Config, db: Db): Context {
  const c = config;
  return {
    db,
    config,
    market: new SimulatedMarket(c.SIMULATOR_SEED),
    payments: c.PAYMENT_PROVIDER === 'stripe' ? new StripeProvider(c.STRIPE_SECRET_KEY!, c.STRIPE_WEBHOOK_SECRET!) : c.PAYMENT_PROVIDER === 'sandbox' ? new SandboxProvider(c) : null,
    tradelocker: c.TRADELOCKER_EMAIL && c.TRADELOCKER_PASSWORD && c.TRADELOCKER_SERVER ? new TradeLocker({ baseUrl: c.TRADELOCKER_URL, email: c.TRADELOCKER_EMAIL, password: c.TRADELOCKER_PASSWORD, server: c.TRADELOCKER_SERVER, developerKey: c.TRADELOCKER_DEVELOPER_KEY }) : null,
    now: Date.now,
  };
}
