import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type Stripe from 'stripe';
import { ApiError, notFound, ok } from '../errors';
import { auth, type AuthedRequest } from '../middleware/auth';
import { OWNER_ROLES, requireOrgRole } from '../middleware/tenant';
import { param, validateBody } from '../middleware/validate';
import type { Store } from '../db/types';
import {
  BILLING_NOT_CONFIGURED,
  billingNotConfigured,
  createBillingClient,
  verifyStripeWebhook,
  type BillingClient,
} from '../integrations/billing';

/**
 * Billing (Assessment 08) — Stripe TEST MODE ONLY. Never real money.
 *
 *  POST /organizations/:orgId/billing/checkout     — org_owner only. Creates a
 *    real Stripe Checkout session (test mode) when STRIPE_SECRET_KEY is set;
 *    otherwise 503 BILLING_NOT_CONFIGURED. Nothing is charged here — the org
 *    plan stays 'free' until the Stripe webhook confirms payment.
 *  GET  /organizations/:orgId/billing/subscription — org_owner only. Stored
 *    { plan, status, stripeCustomerId?, stripeSubscriptionId? }.
 *  POST /webhooks/stripe                           — NO JWT. Exported as
 *    stripeWebhookHandler (below) so it can be mounted by the raw-body
 *    mounting in app.ts (express.raw): req.body MUST be a Buffer, otherwise
 *    signature verification cannot work. Do NOT mount this router under
 *    express.json().
 */

export interface BillingRouteOptions {
  /** Override how the billing client is built (tests pass a fake; defaults to createBillingClient()). */
  billingClientFactory?: () => BillingClient | null;
}

const checkoutSchema = z.object({
  email: z.string().email().optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
});

const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:3000';

export function billingRoutes(store: Store, options: BillingRouteOptions = {}): Router {
  const r = Router();
  r.use(auth);

  const ownerOnly = requireOrgRole(store, (req) => param(req, 'orgId'), OWNER_ROLES);

  r.post('/:orgId/billing/checkout', ownerOnly, validateBody(checkoutSchema), async (req: AuthedRequest, res, next) => {
    try {
      const orgId = param(req, 'orgId');
      const org = await store.findOrgById(orgId);
      if (!org) return next(notFound('Organisation not found'));
      const client = options.billingClientFactory ? options.billingClientFactory() : createBillingClient();
      if (!client) {
        return next(billingNotConfigured(
          'Billing is not configured in this environment: Stripe test mode needs STRIPE_SECRET_KEY (and STRIPE_PRO_PRICE_ID). No checkout was created.',
        ));
      }
      const { url, sessionId } = await client.createCheckoutSession({
        orgId,
        orgName: org.name,
        email: req.body.email ?? req.user!.email,
        successUrl: req.body.successUrl ?? `${FRONTEND_URL}/dashboard?billing=success`,
        cancelUrl: req.body.cancelUrl ?? `${FRONTEND_URL}/dashboard?billing=cancelled`,
      });
      ok(res, { checkoutUrl: url, sessionId });
    } catch (e) { next(e); }
  });

  r.get('/:orgId/billing/subscription', ownerOnly, async (req: AuthedRequest, res, next) => {
    try {
      const orgId = param(req, 'orgId');
      const org = await store.findOrgById(orgId);
      if (!org) return next(notFound('Organisation not found'));
      const billing = await store.getOrgBilling(orgId);
      ok(res, billing ?? { plan: 'free', status: 'none' });
    } catch (e) { next(e); }
  });

  return r;
}

function orgIdFromStripeObject(obj: Record<string, unknown>): string | null {
  const metadata = obj.metadata as Record<string, unknown> | undefined;
  if (metadata && typeof metadata.orgId === 'string') return metadata.orgId;
  if (typeof obj.client_reference_id === 'string') return obj.client_reference_id;
  return null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Stripe webhook handler — NO JWT. Must be mounted with express.raw
 * (see the note at the top of this file) so req.body is a Buffer.
 * Verifies the Stripe signature, dedups by event id, and applies:
 *  - checkout.session.completed → plan 'pro', status 'active'
 *  - customer.subscription.updated → status from Stripe (plan stays 'pro' while active)
 *  - customer.subscription.deleted → plan 'free', status 'cancelled'
 * A replayed event id returns 200 { deduped: true } without re-applying.
 */
export function stripeWebhookHandler(store: Store) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
      if (!webhookSecret) {
        return next(billingNotConfigured(
          'Billing webhooks are not configured in this environment: STRIPE_WEBHOOK_SECRET is not set.',
        ));
      }
      const signature = req.headers['stripe-signature'];
      if (!signature || typeof signature !== 'string') {
        return next(new ApiError(400, 'INVALID_STRIPE_SIGNATURE', 'Missing Stripe-Signature header'));
      }
      if (!Buffer.isBuffer(req.body)) {
        return next(new ApiError(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe webhook expects a raw request body'));
      }
      let event: Stripe.Event;
      try {
        event = verifyStripeWebhook(req.body, signature, webhookSecret);
      } catch {
        return next(new ApiError(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe webhook signature verification failed'));
      }

      if (await store.hasStripeEvent(event.id)) {
        ok(res, { deduped: true });
        return;
      }
      // Record first so a concurrent redelivery cannot apply the event twice.
      await store.storeStripeEvent({ eventId: event.id, type: event.type });

      const obj = event.data.object as unknown as Record<string, unknown>;
      const orgId = orgIdFromStripeObject(obj);
      if (orgId) {
        if (event.type === 'checkout.session.completed') {
          await store.updateOrgBilling(orgId, {
            plan: 'pro',
            status: 'active',
            stripeCustomerId: asString(obj.customer),
            stripeSubscriptionId: asString(obj.subscription),
          });
        } else if (event.type === 'customer.subscription.updated') {
          const status = asString(obj.status);
          await store.updateOrgBilling(orgId, {
            ...(status === 'active' ? { plan: 'pro' as const } : {}),
            ...(status ? { status } : {}),
            stripeCustomerId: asString(obj.customer),
            stripeSubscriptionId: asString(obj.id),
          });
        } else if (event.type === 'customer.subscription.deleted') {
          await store.updateOrgBilling(orgId, {
            plan: 'free',
            status: 'cancelled',
            stripeSubscriptionId: asString(obj.id),
          });
        }
      }
      // Unknown event types (and events without an org id) are acknowledged
      // and recorded, but apply nothing.
      ok(res, { received: true });
    } catch (e) { next(e); }
  };
}

// Re-exported so app.ts / tests can reference the code without importing internals.
export { BILLING_NOT_CONFIGURED };
