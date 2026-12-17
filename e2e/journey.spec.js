import { expect, test } from '@playwright/test';

const API_BASE = process.env.VITE_API_BASE_URL || 'http://127.0.0.1:3001';
const V1_URL = process.env.FIXTURE_V1_URL || 'http://127.0.0.1:4011';
const V2_URL = process.env.FIXTURE_V2_URL || 'http://127.0.0.1:4012';

async function clickNav(page, label) {
  const menuBtn = page.getByRole('button', { name: 'Menu' });
  if (await menuBtn.isVisible()) {
    await menuBtn.click();
  }
  await page.getByRole('button', { name: label }).click();
}

test('complete capture -> redact -> replay -> compare journey', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Create Project' })).toBeVisible();

  const projName = `E2E-Orders-${Date.now()}`;
  await page.getByLabel('Project Name').fill(projName);
  await page.getByLabel('Upstream Base URL').fill(V1_URL);
  await page.getByRole('button', { name: 'Create Project' }).click();

  await expect(page.getByText(`Project "${projName}" created.`)).toBeVisible();

  // Open Project Settings -> add JSON path redaction rule and v2 environment
  await clickNav(page, 'Project Settings');
  const addRuleBtn = page.getByRole('button', { name: '+ Add Rule' });
  await expect(addRuleBtn).toBeEnabled();
  await addRuleBtn.click();
  await page.getByLabel('Selector').first().fill('$.secretToken');
  await page.getByRole('button', { name: /Save/ }).click();
  await expect(page.getByText('Project settings and redaction rules saved.')).toBeVisible();

  await page.getByLabel('Environment Name').fill('v2-fixed');
  await page.getByLabel('Base URL', { exact: true }).fill(V2_URL);
  await page.getByRole('button', { name: 'Add Environment' }).click();
  await expect(page.getByText('Environment "v2-fixed" added.')).toBeVisible();

  // Find project ID from projects API to send a request through the proxy
  const projsRes = await request.get(`${API_BASE}/api/v1/projects`);
  const projsJson = await projsRes.json();
  const project = projsJson.items.find((p) => p.name === projName);
  expect(project).toBeTruthy();

  const capRes = await request.post(`${API_BASE}/capture/${project.id}/api/orders`, {
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer E2E_AUTH_SENTINEL',
    },
    data: { item: 'notebook', secretToken: 'E2E_JSON_SENTINEL' },
  });
  expect(capRes.status()).toBe(500);

  // Navigate to Captures and open the captured record
  await clickNav(page, 'Captures');
  await expect(page.getByText('/api/orders').first()).toBeVisible();
  await page.getByText('/api/orders').first().click();

  // Verify sentinel values are redacted in UI
  const content = await page.content();
  expect(content).not.toContain('E2E_AUTH_SENTINEL');
  expect(content).not.toContain('E2E_JSON_SENTINEL');
  await expect(page.getByText('[REDACTED]').first()).toBeVisible();

  // Select v2-fixed environment and launch replay
  const envSelect = page.getByLabel('Replay Target Environment');
  const options = await envSelect.locator('option').allTextContents();
  const v2Label = options.find((o) => o.includes('v2-fixed'));
  expect(v2Label).toBeTruthy();
  await envSelect.selectOption({ label: v2Label });

  await page.getByRole('button', { name: 'Replay Request' }).click();

  // Wait for worker to finish and show deterministic comparison
  await expect(page.getByText('succeeded')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('500 → 200')).toBeVisible();
  await expect(page.getByText('$.totalCents')).toBeVisible();
});
