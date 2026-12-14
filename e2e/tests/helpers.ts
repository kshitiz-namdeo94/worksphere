import { expect, test, type Page } from '@playwright/test';

// Shared helpers for the E2E suite. Every test registers its own user with
// a unique email, so tests never collide even though they share one
// in-memory API instance.

export function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export interface TestAccount {
  email: string;
  password: string;
  fullName: string;
}

/** Register a brand-new account through the login page UI and land on the dashboard. */
export async function register(page: Page): Promise<TestAccount> {
  const account: TestAccount = {
    email: `${uniqueId('e2e')}@example.test`,
    password: 'TestPassword123',
    fullName: 'E2E Tester',
  };
  await page.goto('/login');
  await page.getByRole('button', { name: 'No account? Create one' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await page.getByLabel('Full name').fill(account.fullName);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return account;
}

/** Create the first organisation from the dashboard's empty state. */
export async function createOrganisation(page: Page, name: string, slug: string): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Welcome to WorkSphere' })).toBeVisible();
  await page.getByLabel('Organisation name').fill(name);
  await page.getByLabel('Slug').fill(slug);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
}

/** Create a project from the Projects page, then open its detail page. */
export async function createProject(page: Page, name: string, description: string): Promise<void> {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await page.getByLabel('Project name').fill(name);
  await page.getByLabel('Description').fill(description);
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}
