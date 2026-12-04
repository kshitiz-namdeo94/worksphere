import request from 'supertest';
import Stripe from 'stripe';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import type { CheckoutSessionInput } from '../src/integrations/billing';

type Api = ReturnType<typeof request>;

const WEBHOOK_SECRET = 'whsec_test_secret_123';

async function register(api: Api, email: string) {
  const reg = await api.post('/api/v1/auth/register').send({ email, password: 'password123', fullName: 'Test User' });
  expect(reg.status).toBe(201);
  return { token: reg.body.data.accessToken as string, userId: reg.body.data.user.id as string };
}
async function makeOrg(api: Api, token: string, slug: string) {
  const res = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`).send({ name: `Org ${slug}`, slug });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

/** Build a Stripe test event payload + a REAL test signature for it. */
function signedCheckoutCompleted(orgId: string, eventId: string) {
  const stripe = new Stripe('sk_test_dummy_for_signature');
  const payload = JSON.stringify({
    id: eventId,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_completed_1',
        client_reference_id: orgId,
        metadata: { orgId },
        customer: 'cus_test_123',
        subscription: 'sub_test_123',
      },
    },
  });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return { payload, header };
}

describe('billing (Stripe test mode only)', () => {
  const savedSecretKey = process.env.STRIPE_SECRET_KEY;
  const savedWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  beforeEach(() => {
    // No live Stripe in tests: the "not configured" path is the default.
    delete process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  });
  afterEach(() => {
    if (savedSecretKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = savedSecretKey;
    if (savedWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = savedWebhookSecret;
  });

  it('checkout returns 503 BILLING_NOT_CONFIGURED and subscription defaults to free/none when Stripe is not configured', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const { token } = await register(api, 'owner@example.test');
    const orgId = await makeOrg(api, token, 'org-unconfigured');

    const checkout = await api.post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .set('Authorization', `Bearer ${token}`).send({});
    expect(checkout.status).toBe(503);
    expect(checkout.body.success).toBe(false);
    expect(checkout.body.error.code).toBe('BILLING_NOT_CONFIGURED');

    const sub = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${token}`);
    expect(sub.status).toBe(200);
    expect(sub.body.data).toEqual({ plan: 'free', status: 'none' });
  });

  it('checkout with a fake billing client returns the fake URL and stores nothing yet (plan stays free until the webhook)', async () => {
    const store = new MemoryStore();
    const fakeClient = {
      createCheckoutSession: jest.fn(async (_input: CheckoutSessionInput) => ({
        url: 'https://checkout.stripe.com/test/cs_test_fake',
        sessionId: 'cs_test_fake',
      })),
    };
    const api = request(createApp(store, { billingClientFactory: () => fakeClient }));
    const { token } = await register(api, 'owner2@example.test');
    const orgId = await makeOrg(api, token, 'org-fake');

    const checkout = await api.post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'buyer@example.test' });
    expect(checkout.status).toBe(200);
    expect(checkout.body.data.checkoutUrl).toBe('https://checkout.stripe.com/test/cs_test_fake');
    expect(checkout.body.data.sessionId).toBe('cs_test_fake');
    expect(fakeClient.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(fakeClient.createCheckoutSession.mock.calls[0][0].orgId).toBe(orgId);

    const sub = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${token}`);
    expect(sub.body.data).toEqual({ plan: 'free', status: 'none' });
  });

  it('Stripe webhook: checkout.session.completed upgrades the org to pro/active; a replay is deduped', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const { token } = await register(api, 'owner3@example.test');
    const orgId = await makeOrg(api, token, 'org-webhook');

    const { payload, header } = signedCheckoutCompleted(orgId, 'evt_test_completed_1');
    const first = await api.post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', header)
      .send(payload);
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ received: true });

    const sub = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${token}`);
    expect(sub.status).toBe(200);
    expect(sub.body.data.plan).toBe('pro');
    expect(sub.body.data.status).toBe('active');
    expect(sub.body.data.stripeCustomerId).toBe('cus_test_123');
    expect(sub.body.data.stripeSubscriptionId).toBe('sub_test_123');

    // Replay the exact same event: deduped, no duplicate application.
    const replay = await api.post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', header)
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual({ deduped: true });

    const subAfter = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${token}`);
    expect(subAfter.body.data).toEqual(sub.body.data);
  });

  it('Stripe webhook: bad signature returns 400 INVALID_STRIPE_SIGNATURE and changes nothing', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const { token } = await register(api, 'owner4@example.test');
    const orgId = await makeOrg(api, token, 'org-badsig');
    const { payload } = signedCheckoutCompleted(orgId, 'evt_test_badsig_1');

    const res = await api.post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', 't=1234567890,v1=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef')
      .send(payload);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_STRIPE_SIGNATURE');

    const sub = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${token}`);
    expect(sub.body.data).toEqual({ plan: 'free', status: 'none' });
  });

  it('Stripe webhook: missing webhook secret returns 503', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const { token } = await register(api, 'owner5@example.test');
    const orgId = await makeOrg(api, token, 'org-nosecret');
    const { payload, header } = signedCheckoutCompleted(orgId, 'evt_test_nosecret_1');

    delete process.env.STRIPE_WEBHOOK_SECRET;
    const res = await api.post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', header)
      .send(payload);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('BILLING_NOT_CONFIGURED');
  });

  it('Stripe webhook: customer.subscription.deleted downgrades the org to free/cancelled', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const { token } = await register(api, 'owner6@example.test');
    const orgId = await makeOrg(api, token, 'org-cancelled');
    await store.updateOrgBilling(orgId, { plan: 'pro', status: 'active', stripeCustomerId: 'cus_test_123', stripeSubscriptionId: 'sub_test_123' });

    const stripe = new Stripe('sk_test_dummy_for_signature');
    const payload = JSON.stringify({
      id: 'evt_test_deleted_1',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_test_123', customer: 'cus_test_123', status: 'canceled', metadata: { orgId } } },
    });
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const res = await api.post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', header)
      .send(payload);
    expect(res.status).toBe(200);

    const sub = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${token}`);
    expect(sub.body.data.plan).toBe('free');
    expect(sub.body.data.status).toBe('cancelled');
  });

  it('non-owners cannot call checkout or subscription (403); unauthenticated callers get 401', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const owner = await register(api, 'owner7@example.test');
    const member = await register(api, 'member7@example.test');
    const orgId = await makeOrg(api, owner.token, 'org-roles');
    await store.addMembership(orgId, member.userId, 'member');

    const checkoutAsMember = await api.post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .set('Authorization', `Bearer ${member.token}`).send({});
    expect(checkoutAsMember.status).toBe(403);

    const subAsMember = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`)
      .set('Authorization', `Bearer ${member.token}`);
    expect(subAsMember.status).toBe(403);

    const noAuth = await api.get(`/api/v1/organizations/${orgId}/billing/subscription`);
    expect(noAuth.status).toBe(401);

    const stranger = await register(api, 'stranger7@example.test');
    const checkoutAsStranger = await api.post(`/api/v1/organizations/${orgId}/billing/checkout`)
      .set('Authorization', `Bearer ${stranger.token}`).send({});
    expect(checkoutAsStranger.status).toBe(403);
  });
});
