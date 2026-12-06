import { test, expect } from '../fixtures/test';
import { Editor } from '../helpers/editor';

// Saved keys and tokens live in the OS keychain on the desktop (secretStore.ts),
// and in localStorage on the web. The unit tests drive the store against a fake
// keychain; these run the real boot against the mocked `abs_secret_*` commands,
// which is the wiring SecretsGate and every secret-reading store depend on.
// The Rust commands themselves are not run (see README, "What CI does and does
// not cover").

const PLAIN_KEY = 'open-screenshot-generator.ai-settings';
const OLD_VALUE = JSON.stringify({ fixture: 'left in localStorage by an earlier version' });

/** Plaintext an earlier version left behind, planted before the first script of the first load only. */
async function plantOldSecret(page: import('@playwright/test').Page) {
  await page.addInitScript(
    ({ key, value }) => {
      // A reload must see what the first load left, not a fresh plant.
      if (sessionStorage.getItem('__e2e_planted__')) return;
      sessionStorage.setItem('__e2e_planted__', '1');
      localStorage.setItem(key, value);
    },
    { key: PLAIN_KEY, value: OLD_VALUE }
  );
}

test.describe('secrets on the desktop', () => {
  test.beforeEach(({ isDesktop }) => {
    test.skip(!isDesktop, 'The keychain is the desktop shell’s. The web keeps secrets in localStorage.');
  });

  test('a value an earlier version saved in localStorage moves into the keychain and the plaintext is deleted', async ({ page, tauri }) => {
    await plantOldSecret(page);
    await new Editor(page).goto();

    await expect.poll(async () => (await tauri.keychain())['ai-settings'], { timeout: 15_000 }).toBe(OLD_VALUE);
    expect(await page.evaluate((key) => localStorage.getItem(key), PLAIN_KEY)).toBeNull();

    // And it is still there after a reload: the keychain outlives the page.
    await new Editor(page).goto();
    expect((await tauri.keychain())['ai-settings']).toBe(OLD_VALUE);
    expect(await page.evaluate((key) => localStorage.getItem(key), PLAIN_KEY)).toBeNull();
  });

  test.describe('with no keychain to reach', () => {
    test.use({ tauriConfig: { errors: { abs_secret_get: 'No Secret Service is running', abs_secret_set: 'No Secret Service is running' } } });

    test('the plaintext stays where it is, and the editor still opens', async ({ page, tauri }) => {
      await plantOldSecret(page);
      // SecretsGate holds the editor back for at most ten seconds, and an answer that is a refusal is quicker than that.
      await new Editor(page).goto();

      expect(await page.evaluate((key) => localStorage.getItem(key), PLAIN_KEY)).toBe(OLD_VALUE);
      expect(await tauri.keychain()).toEqual({});
    });
  });
});
