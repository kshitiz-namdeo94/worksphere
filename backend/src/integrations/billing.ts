import Stripe from 'stripe';
import { ApiError } from '../errors';

/**
 * Sandbox payments (Assessment 08) — Stripe TEST MODE ONLY. Never real money.
 *
 * Two modes, and the code is honest about which one is active:
 *  - REAL provider path: STRIPE_SECRET_KEY is set. A real Stripe SDK client
 *    is constructed and checkout sessions are created against Stripe test
 *    mode. The price id comes from STRIPE_PRO_PRICE_ID (a test-mode price
 *    id from a Stripe test-mode product) — no live price id is hardcoded.
 *  - NOT CONFIGURED: STRIPE_SECRET_KEY is unset. createBillingClient()
 *    returns null and the routes answer 503 BILLING_NOT_CONFIGURED. No fake
 *    checkout URL is ever produced.
 *
 * Secrets are read from process.env at REQUEST time (not import time) so
 * tests can toggle them.
 */

export interface CheckoutSessionInput {
  orgId: string;
  orgName: string;
  email: string;
  successUrl: string;
  cancelUrl: string;
}

export interface BillingClient {
  createCheckoutSession(input: CheckoutSessionInput): Promise<{ url: string; sessionId: string }>;
}

export const BILLING_NOT_CONFIGURED = 'BILLING_NOT_CONFIGURED';

export function billingNotConfigured(message: string): ApiError {
  return new ApiError(503, BILLING_NOT_CONFIGURED, message);
}

/** Build the real Stripe client when STRIPE_SECRET_KEY is set; otherwise null (callers answer 503). */
export function createBillingClient(): BillingClient | null {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) return null;
  const stripe = new Stripe(secretKey);
  return {
    async createCheckoutSession(input: CheckoutSessionInput): Promise<{ url: string; sessionId: string }> {
      const priceId = process.env.STRIPE_PRO_PRICE_ID;
      if (!priceId) {
        throw billingNotConfigured(
          'Billing is not configured in this environment: STRIPE_PRO_PRICE_ID is not set. Create a product + price in Stripe test mode and set STRIPE_PRO_PRICE_ID to its test price id.',
        );
      }
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer_email: input.email,
        client_reference_id: input.orgId,
        line_items: [{ price: priceId, quantity: 1 }],
        metadata: { orgId: input.orgId, orgName: input.orgName },
        // Propagate the org onto the subscription so later
        // customer.subscription.* webhook events can resolve it.
        subscription_data: { metadata: { orgId: input.orgId } },
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      });
      if (!session.url) throw new ApiError(502, 'BILLING_ERROR', 'Stripe did not return a checkout URL');
      return { url: session.url, sessionId: session.id };
    },
  };
}

/**
 * Verify a Stripe webhook signature against the raw request body.
 * `rawBody` MUST be the untouched Buffer (express.raw) — if express.json()
 * parsed it first, verification will fail. Throws on a bad signature;
 * callers map that to 400 INVALID_STRIPE_SIGNATURE.
 */
/**
 * The Stripe SDK requires an API key string to construct a client, but
 * webhook signature verification (constructEvent) only uses the webhook
 * secret — the API key is never sent anywhere here. This constant is NOT
 * a credential: it is a deliberately inert placeholder used only so the
 * client can be constructed when Stripe is otherwise unconfigured.
 */
const WEBHOOK_VERIFY_ONLY_KEY = 'verification-only-not-a-credential';

export function verifyStripeWebhook(rawBody: Buffer, signature: string, webhookSecret: string): Stripe.Event {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? WEBHOOK_VERIFY_ONLY_KEY);
  return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
}
