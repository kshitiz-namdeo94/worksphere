import type { ReactNode } from 'react';
import './globals.css';
import { AuthProvider } from '../lib/auth';

export const metadata = { title: 'WorkSphere', description: 'Multi-tenant project management' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><AuthProvider>{children}</AuthProvider></body>
    </html>
  );
}
