// OWNER: S20 e2e-harness. Minimal smoke the harness can pass before features land:
// the server is up and dev-login works. S20 grows e2e/smoke/*.spec.ts into the full
// cross-cutting journey (see PLAN.md S20 acceptance).
import { test, expect } from '../fixtures/test';

test('server is up and dev-login works', async ({ page, signIn }) => {
  const { userId } = await signIn();
  expect(userId).toBeTruthy();
  const me = await page.request.get('/api/auth/me');
  expect((await me.json()).user.id).toBe(userId);
});
