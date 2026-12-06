/**
 * What the approval dialog shows for an agent call that sends something out or
 * removes the user's work. Built from the tool's own preview on the host side,
 * so the words on screen are the ones that will be sent, not the model's
 * account of them.
 */
export interface ApprovalRow {
  label: string;
  value: string;
}

export interface ApprovalDetails {
  title: string;
  /** One line on where it goes or what it removes. */
  effect: string;
  rows: ApprovalRow[];
}

export interface ApprovalRequest {
  tool: string;
  kind: 'external' | 'destructive';
  details: ApprovalDetails;
}

const HEADINGS: Record<string, { title: string; effect: string }> = {
  send_prepared_store_review_reply: { title: 'Send a public reply to a store review', effect: 'Everyone can read this reply on the store, under your name' },
  apply_store_listing_drafts: { title: 'Send listing changes to the store', effect: 'The store page changes, and a version may go to review' },
  publish_website_draft: { title: 'Publish the website', effect: 'The pages go public on the GitHub Pages repository below' },
  translate_website_draft: { title: 'Translate the website', effect: 'The site text goes to the translation service, which may charge' },
  set_cloud_project_sharing: { title: 'Change link sharing for the cloud copy', effect: 'Turning it on lets anyone with the link open the project' },
  create_project_cloud_copy: { title: 'Save the project to the cloud', effect: 'The project is uploaded to your account' },
  request_project_account_sync: { title: 'Sync the project to your connected account', effect: 'The project data is sent to your connected provider' },
  start_project_collaboration: { title: 'Join a live editing room', effect: 'People in the room can change this project' },
  stop_project_collaboration: { title: 'Leave the live editing room', effect: 'Live editing with others stops' },
  restore_project_version: { title: 'Restore a saved version', effect: 'The open project is replaced. The current state is saved first' },
  delete_artboard: { title: 'Delete an artboard', effect: 'The artboard and everything on it are removed' },
  delete_element: { title: 'Delete a layer', effect: 'The layer is removed from the artboard' },
  delete_asset: { title: 'Delete an uploaded file', effect: 'The file is removed and layers using it lose their picture' },
  remove_locales: { title: 'Remove languages', effect: 'Their translations are deleted' },
  reset_locale_overrides: { title: 'Reset language overrides', effect: 'Per-language changes go back to the base design' },
  apply_template: { title: 'Replace the project with a template', effect: 'The open boards are replaced' },
};

const MAX_VALUE = 1200;
const MAX_ROWS = 24;

/** The arguments with everything the model could use to claim consent removed. */
export function stripConsent(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === 'confirmed' || key === 'dryRun' || key.startsWith('expected')) continue;
    out[key] = value;
  }
  return out;
}

function show(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 1) ?? String(value);
  return Array.from(text).length > MAX_VALUE ? `${Array.from(text).slice(0, MAX_VALUE).join('')}...` : text;
}

function generic(data: Record<string, unknown>): ApprovalRow[] {
  return Object.entries(data)
    .filter(([key]) => key !== 'dryRun' && !key.startsWith('expected'))
    .slice(0, MAX_ROWS)
    .map(([key, value]) => ({ label: key, value: show(value) }));
}

export function describeApproval(tool: string, data: Record<string, unknown>): ApprovalDetails {
  const heading = HEADINGS[tool] ?? { title: `Run ${tool}`, effect: 'This changes something outside the open design' };
  let rows: ApprovalRow[];
  if (tool === 'send_prepared_store_review_reply') {
    const review = (data.review ?? {}) as { title?: unknown; body?: unknown };
    rows = [
      { label: 'Review', value: show([review.title, review.body].filter((part) => typeof part === 'string' && part).join('\n')) },
      { label: 'Reply to send', value: show(data.proposed ?? '') },
    ];
  } else if (tool === 'apply_store_listing_drafts' && Array.isArray(data.changes)) {
    rows = (data.changes as Array<Record<string, unknown>>).slice(0, MAX_ROWS).map((change) => ({
      label: `${String(change.locale)} / ${String(change.field)}`,
      value: `Now: ${show(change.before ?? '')}\nNew: ${show(change.after ?? '')}`,
    }));
  } else {
    rows = generic(data);
  }
  return { ...heading, rows };
}
