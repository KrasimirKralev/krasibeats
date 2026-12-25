// The screen runs under the core's content security policy without breaking anything:
// the window may lack Chromium's OS sandbox, so the policy is the page's own guard.
import { expect, openApp, test } from './helpers.ts';

test('the screen loads and works under the strict content security policy', async ({
  page,
  core,
}) => {
  const policies: string[] = [];
  page.on('response', (r) => {
    if (r.request().resourceType() === 'document') {
      policies.push(r.headers()['content-security-policy'] ?? '');
    }
  });
  const refused: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) refused.push(m.text());
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { kbRefused: string[] }).kbRefused ??= [];
      (window as unknown as { kbRefused: string[] }).kbRefused.push(
        `${e.violatedDirective} ${e.blockedURI}`,
      );
    });
  });

  await openApp(page, core);
  await expect(page.getByRole('group', { name: 'RHYTHM channel' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: /agent/i })).toBeVisible();

  expect(policies.length).toBeGreaterThan(0);
  expect(policies.every((p) => p.includes("script-src 'self'"))).toBe(true);
  const inPage = await page.evaluate(
    () => (window as unknown as { kbRefused?: string[] }).kbRefused ?? [],
  );
  expect([...refused, ...inPage]).toEqual([]);
});
