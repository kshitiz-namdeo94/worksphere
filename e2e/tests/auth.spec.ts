import { expect, test } from '@playwright/test';
import { register } from './helpers';

// Failure path (Assessment 12): signing in with the wrong password shows
// the error and does not log the user in.
test('sign-in with a wrong password shows an error and stays on the login page', async ({ page }) => {
  const account = await register(page);

  // Sign out through the UI, back to a signed-out state.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to WorkSphere' })).toBeVisible();

  // Try the same account with the wrong password.
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill('WrongPassword123');
  await page.getByRole('button', { name: 'Sign in' }).click();

  // The error is shown, and the user is NOT logged in: still on the login
  // page, no dashboard, no signed-in header.
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to WorkSphere' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden();
});

// Boundary case: a signed-out visitor who opens a protected page is sent
// to the login page instead of seeing the app.
test('signed-out visitor opening /dashboard is redirected to /login', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to WorkSphere' })).toBeVisible();
});
