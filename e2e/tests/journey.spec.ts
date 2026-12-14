import { expect, test } from '@playwright/test';
import { createOrganisation, createProject, register, uniqueId } from './helpers';

// Full user journey (Assessment 12 main success path), driven entirely
// through the UI with the labels/buttons the pages actually render.
// The task-edit step uses the edit form added to the project page in
// Step 8 (title + status, saved with the task's current version).

test('full journey: register → organisation → project → task → edit → analytics', async ({ page }) => {
  const orgName = uniqueId('Org');
  const orgSlug = uniqueId('org').toLowerCase();
  const projectName = uniqueId('Project');
  const taskTitle = uniqueId('E2E task');
  const editedTitle = `${taskTitle} (edited)`;

  // 1. Register a new account.
  await register(page);

  // 2. Create an organisation.
  await createOrganisation(page, orgName, orgSlug);
  await expect(page.getByText(`Organisations: ${orgName} (org_owner)`)).toBeVisible();

  // 3. Create a project and open it.
  await createProject(page, projectName, 'Created by the Playwright E2E suite.');

  // 4. Create a task and assert it is visible in the list.
  await page.getByLabel('New task title').fill(taskTitle);
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();

  // 5. Edit the task through the UI (title + status, saved with optimistic
  // locking — the form sends the task's current version, so a stale edit
  // would be rejected 409 instead of silently overwriting).
  await page.getByRole('button', { name: 'Details & attachments' }).click();
  await expect(page.getByRole('heading', { name: `Task: ${taskTitle}` })).toBeVisible();
  await page.getByLabel('Edit task title').fill(editedTitle);
  await page.getByLabel('Edit task status').selectOption('in_progress');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Task updated.')).toBeVisible();
  await expect(page.getByRole('heading', { name: editedTitle, exact: true })).toBeVisible();

  // 6. The edited task is findable again through the UI's own search filter.
  await page.getByLabel('Search tasks').fill(editedTitle);
  await expect(page.getByRole('heading', { name: editedTitle, exact: true })).toBeVisible();
  await expect(page.getByText('No tasks match these filters.')).toBeHidden();

  // 7. Analytics loads for the project (real numbers from the analytics
  // service, not an error state). With one in-progress task the health
  // line reads "0 of 1 tasks done".
  //
  // Observed behaviour, not a test workaround: the Analytics section is
  // fetched once when the project page loads, so it still shows the
  // zero-task snapshot right after a task is created ("No tasks yet").
  // Reloading the page — what a user does to see fresh numbers — fetches
  // analytics again with the task included. That staleness is flagged in
  // e2e/README.md for the frontend owner; this test reloads and then
  // asserts the numbers match the task that was created.
  await page.reload();
  await expect(page.getByRole('heading', { name: editedTitle, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Project health:/ })).toBeVisible();
  await expect(page.getByText('0 of 1 tasks done (0% complete)')).toBeVisible();
  await expect(page.getByText('Analytics is currently unavailable')).toBeHidden();
});
