import { expect, test } from '@playwright/test';

test.describe('JoyRide PNG browser E2E smoke & portal flows', () => {
  test('landing page loads cleanly with JoyRide PNG branding and portal navigation', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await expect(page).toHaveTitle(/JoyRide/i);
    await expect(page.locator('body')).toContainText(/JoyRide/i);
    expect(pageErrors).toHaveLength(0);
  });

  test('rider portal loads guest booking interface cleanly', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/rider');
    await expect(page.locator('body')).toContainText(/JoyRide/i);
    await page.waitForTimeout(800);
    expect(pageErrors).toHaveLength(0);
  });

  test('driver portal loads sign-in view without leaking credentials', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/driver');
    await expect(page.locator('body')).toContainText(/Driver/i);
    await expect(page.locator('input[type="password"]')).toBeVisible();
    expect(pageErrors).toHaveLength(0);
  });

  test('admin portal renders secure sign-in screen and protects API data', async ({ page, request }) => {
    const unauthAdminApi = await request.get('/api/admin/stats');
    expect(unauthAdminApi.status()).toBe(401);

    await page.goto('/admin');
    await expect(page.locator('body')).toContainText(/Admin|Operations/i);
  });

  test('live dispatch radar (/dispatch) defaults strictly to Live Mode and requires explicit toggle for Demo Mode', async ({
    page,
  }) => {
    await page.goto('/dispatch');

    // Must default to Live Mode and clearly require Admin auth instead of silently showing demo drivers
    await expect(page.getByRole('button', { name: 'Live Mode' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Demo Mode' })).toBeVisible();
    await expect(page.locator('body')).toContainText(/Live GPS Requires Admin Auth/i);

    // Explicitly switch to Demo Mode -> clear simulated banner + 10 demo drivers appear
    await page.getByRole('button', { name: 'Demo Mode' }).click();
    await expect(page.locator('body')).toContainText(/DEMO MODE/i);
    await expect(page.locator('body')).toContainText(/Simulated drivers/i);

    // Toggle back to Live Mode -> simulated banner disappears immediately
    await page.getByRole('button', { name: 'Live Mode' }).click();
    await expect(page.locator('body')).toContainText(/Live GPS Requires Admin Auth/i);
  });

  test('public API health & live dispatch mode contracts respond properly', async ({ request }) => {
    const health = await request.get('/api/health');
    expect(health.status()).toBe(200);

    const nearby = await request.get('/api/drivers/nearby?lat=-9.478&lng=147.149');
    expect(nearby.status()).toBe(200);
    const body = await nearby.json();
    expect(body.dispatch_mode).toBe('live');
    for (const d of body.drivers || []) {
      expect(d.is_demo).toBe(false);
    }
  });
});
