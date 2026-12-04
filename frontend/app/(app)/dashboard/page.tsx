'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ApiError, apiFetch, createCheckout, createWebhook, deleteWebhook, getSubscription, listWebhooks, WEBHOOK_EVENTS, type BillingSubscription, type OrgWebhook, type OrgWithRole, type Project } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';

export default function DashboardPage() {
  const { setRole } = useAuth();
  const [orgs, setOrgs] = useState<OrgWithRole[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  // Step 5 (Assessment 08): outbound webhooks + billing for the first org.
  // Both are org_owner-only on the API, so these sections only load for owners.
  const [isOwner, setIsOwner] = useState(false);
  const [webhooks, setWebhooks] = useState<OrgWebhook[]>([]);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookEvents, setWebhookEvents] = useState<string[]>(['task.created']);
  const [createdSecret, setCreatedSecret] = useState('');
  const [webhookMessage, setWebhookMessage] = useState('');
  const [billing, setBilling] = useState<BillingSubscription | null>(null);
  const [billingError, setBillingError] = useState('');
  const [billingLoading, setBillingLoading] = useState(false);

  async function load() {
    setLoading(true); setError('');
    try {
      const list = await apiFetch<OrgWithRole[]>('/organizations');
      setOrgs(list);
      if (list[0]) {
        setRole(list[0].role);
        const ps = await apiFetch<Project[]>(`/organizations/${list[0].org.id}/projects`);
        setProjects(ps);
        const owner = list[0].role === 'org_owner' || list[0].role === 'platform_admin';
        setIsOwner(owner);
        if (owner) {
          const orgId = list[0].org.id;
          listWebhooks(orgId).then(setWebhooks).catch(() => { /* webhooks stay empty; the section shows its own note */ });
          setBillingLoading(true);
          getSubscription(orgId).then(setBilling)
            .catch((err: Error) => setBillingError(err.message))
            .finally(() => setBillingLoading(false));
        }
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to load'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  async function createOrg(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/organizations', { method: 'POST', body: JSON.stringify({ name: orgName, slug: orgSlug }) });
    setOrgName(''); setOrgSlug(''); await load();
  }
  async function addWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!orgs[0]) return;
    setWebhookMessage('');
    setCreatedSecret('');
    try {
      const created = await createWebhook(orgs[0].org.id, { url: webhookUrl, events: webhookEvents });
      setCreatedSecret(created.secret);
      setWebhooks((prev) => [...prev, created]);
      setWebhookUrl('');
      setWebhookMessage('Webhook created. Copy the secret below — it is shown once and never again.');
    } catch (err) {
      setWebhookMessage(err instanceof Error ? err.message : 'Could not create webhook.');
    }
  }
  async function removeWebhook(webhookId: string) {
    if (!orgs[0] || !window.confirm('Delete this webhook?')) return;
    await deleteWebhook(orgs[0].org.id, webhookId);
    setWebhooks((prev) => prev.filter((w) => w.id !== webhookId));
  }
  async function upgradeToPro() {
    if (!orgs[0]) return;
    setBillingError('');
    setBillingLoading(true);
    try {
      const { checkoutUrl } = await createCheckout(orgs[0].org.id);
      window.location.href = checkoutUrl;
    } catch (err) {
      // 503 here means Stripe is not configured — never a fake checkout.
      setBillingError(err instanceof ApiError && err.status === 503
        ? 'Billing is not configured in this environment (Stripe test mode needs STRIPE_SECRET_KEY). No checkout was created.'
        : err instanceof Error ? err.message : 'Could not start checkout.');
    } finally {
      setBillingLoading(false);
    }
  }
  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert" className="text-red-600">{error}</p>;
  if (orgs.length === 0) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Welcome to WorkSphere</h1>
        <p className="mt-2 text-slate-600">Create your first organisation to get started.</p>
        <form onSubmit={createOrg} className="mt-4 space-y-3 rounded border bg-white p-4">
          <input aria-label="Organisation name" placeholder="Organisation name" value={orgName} onChange={(e) => setOrgName(e.target.value)} required className="w-full rounded border px-3 py-2" />
          <input aria-label="Slug" placeholder="slug-like-this" value={orgSlug} onChange={(e) => setOrgSlug(e.target.value)} required className="w-full rounded border px-3 py-2" />
          <button className="rounded bg-slate-900 px-4 py-2 text-white">Create organisation</button>
        </form>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-2xl font-bold">Dashboard</h1>
      <p className="mt-1 text-slate-600">Organisations: {orgs.map((o) => `${o.org.name} (${o.role})`).join(', ')}</p>
      <h2 className="mt-6 text-lg font-semibold">Projects</h2>
      {projects.length === 0 ? <p className="mt-2 text-slate-500">No projects yet — create one from the Projects page.</p> : (
        <ul className="mt-2 space-y-2">{projects.map((p) => (
          <li key={p.id} className="rounded border bg-white p-4"><Link href={`/projects/${p.id}`} className="font-medium text-blue-700 underline">{p.name}</Link><p className="text-sm text-slate-600">{p.description ?? ''}</p></li>
        ))}</ul>
      )}

      {isOwner ? (
        <>
          <section className="mt-8 rounded border bg-white p-4">
            <h2 className="text-lg font-semibold">Webhooks</h2>
            <p className="mt-1 text-sm text-slate-500">WorkSphere posts task and comment events to these URLs, signed with HMAC-SHA256 (header X-WorkSphere-Signature).</p>
            {webhooks.length === 0 ? <p className="mt-2 text-sm text-slate-500">No webhooks yet.</p> : (
              <ul className="mt-2 space-y-1 text-sm">{webhooks.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-2">
                  <span>{w.url} — {w.events.join(', ')}</span>
                  <button onClick={() => removeWebhook(w.id)} className="text-red-700 underline">Delete</button>
                </li>
              ))}</ul>
            )}
            {webhookMessage ? <p role="status" className="mt-2 text-sm text-slate-600">{webhookMessage}</p> : null}
            {createdSecret ? (
              <p className="mt-2 rounded bg-amber-50 p-2 text-sm">
                Secret (shown once — copy it now): <code className="break-all">{createdSecret}</code>{' '}
                <button onClick={() => { void navigator.clipboard.writeText(createdSecret); }} className="text-blue-700 underline">Copy</button>
              </p>
            ) : null}
            <form onSubmit={addWebhook} className="mt-3 space-y-2">
              <input aria-label="Webhook URL" type="url" placeholder="https://example.com/hooks/worksphere" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} required className="w-full rounded border px-3 py-2" />
              <div className="flex flex-wrap gap-3 text-sm">
                {WEBHOOK_EVENTS.map((event) => (
                  <label key={event} className="flex items-center gap-1">
                    <input type="checkbox" checked={webhookEvents.includes(event)} onChange={(e) => setWebhookEvents((prev) => e.target.checked ? [...prev, event] : prev.filter((x) => x !== event))} />
                    {event}
                  </label>
                ))}
              </div>
              <button className="rounded bg-slate-900 px-4 py-2 text-white">Add webhook</button>
            </form>
          </section>

          <section className="mt-8 rounded border bg-white p-4">
            <h2 className="text-lg font-semibold">Billing</h2>
            {billingLoading && !billing ? <p className="mt-2 text-sm text-slate-500">Loading billing…</p> : null}
            {billing ? (
              <p className="mt-2 text-sm text-slate-600">
                Plan: <strong>{billing.plan}</strong> · Status: <strong>{billing.status}</strong>
                {billing.stripeCustomerId ? ` · Customer: ${billing.stripeCustomerId}` : ''}
              </p>
            ) : null}
            {billingError ? <p role="alert" className="mt-2 text-sm text-red-600">{billingError}</p> : null}
            {billing && billing.plan !== 'pro' ? (
              <button onClick={upgradeToPro} disabled={billingLoading} className="mt-3 rounded bg-slate-900 px-4 py-2 text-white disabled:bg-slate-400">
                {billingLoading ? 'Starting checkout…' : 'Upgrade to Pro'}
              </button>
            ) : null}
            <p className="mt-2 text-sm text-slate-500">Payments use Stripe test mode only — no real money is ever taken. Without STRIPE_SECRET_KEY configured, checkout is unavailable.</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
