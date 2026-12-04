'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '../../../lib/auth';

export default function LoginPage() {
  const { login, register } = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      if (mode === 'login') await login(email, password);
      else await register(email, password, fullName);
      router.push('/dashboard');
    } catch (err) { setError(err instanceof Error ? err.message : 'Something went wrong'); }
  }
  return (
    <main className="mx-auto max-w-md px-6 py-16">
      <h1 className="text-2xl font-bold">{mode === 'login' ? 'Sign in to WorkSphere' : 'Create your account'}</h1>
      <form onSubmit={submit} className="mt-6 space-y-4 rounded border bg-white p-6">
        {mode === 'register' ? (
          <div><label htmlFor="fullName" className="block text-sm font-medium">Full name</label>
          <input id="fullName" value={fullName} onChange={(e) => setFullName(e.target.value)} required className="mt-1 w-full rounded border px-3 py-2" /></div>
        ) : null}
        <div><label htmlFor="email" className="block text-sm font-medium">Email</label>
        <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className="mt-1 w-full rounded border px-3 py-2" /></div>
        <div><label htmlFor="password" className="block text-sm font-medium">Password</label>
        <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} className="mt-1 w-full rounded border px-3 py-2" /></div>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
        <button type="submit" className="w-full rounded bg-slate-900 px-4 py-2 text-white">{mode === 'login' ? 'Sign in' : 'Create account'}</button>
      </form>
      <button onClick={() => setMode(mode === 'login' ? 'register' : 'login')} className="mt-4 text-sm text-blue-700 underline">
        {mode === 'login' ? 'No account? Create one' : 'Already have an account? Sign in'}
      </button>
    </main>
  );
}
