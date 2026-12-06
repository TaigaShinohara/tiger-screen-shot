import type { Page } from '@playwright/test';

/**
 * Answers the dialog the app opens when its own agent calls a tool that sends
 * something out or removes the user's work. The click is a real one (Playwright
 * drives the browser's input), which is what the app counts: a click the page
 * makes itself is refused. Returns what each dialog showed, in order, and a
 * way to stop answering. Call it at the start of a spec that makes such calls
 * as the agent, with `answer: 'deny'` to check a refusal.
 */
export function answerAgentApprovals(page: Page, answer: 'allow' | 'deny' = 'allow') {
  const shown: string[] = [];
  let stopped = false;
  void (async () => {
    while (!stopped && !page.isClosed()) {
      try {
        const dialog = page.getByTestId('agent-approval-dialog');
        if (await dialog.isVisible()) {
          shown.push(await dialog.innerText());
          await dialog.getByRole('button', { name: answer === 'allow' ? 'Allow' : 'Deny' }).click({ timeout: 2_000 });
          // The dialog fades out after the click, and must not be counted twice.
          await dialog.waitFor({ state: 'hidden', timeout: 5_000 });
        }
      } catch {
        // Closed page or a dialog that went away on its own: look again.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  })();
  return { shown, stop: () => { stopped = true; } };
}
