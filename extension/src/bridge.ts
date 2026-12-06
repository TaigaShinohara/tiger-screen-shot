import { askToApprove } from './approval';
import { originsOfMatches } from './origins';
import {
  EXT_SOURCE,
  PAGE_SOURCE,
  type ExtMessage,
  type OriginCommand,
  type OriginStatus,
  type PageMessage,
  type RunResponse,
} from './protocol';

/**
 * Runs inside the Open Screenshot Generator page. Relays window.postMessage traffic to
 * the background worker and back, which is what lets the app detect the
 * extension without knowing its id (unpacked installs get a random one).
 *
 * Only `{prompt, images} -> replyText` crosses this boundary. The page never
 * sees a cookie, a token, or anything else from the assistant's origin.
 *
 * What the page can ask for is a prompt run in the user's signed-in assistant,
 * so this script answers only the page it was injected into, only when that
 * page's origin is one the manifest lists, and only after the user has allowed
 * that origin (the editor this extension ships for is allowed by installing
 * it). The background worker checks all of it again from the sender, because
 * nothing in this script's own world is out of the page's reach.
 */

const VERSION = chrome.runtime.getManifest().version;
const PAGE_ORIGIN = window.location.origin;
const LISTED = originsOfMatches(chrome.runtime.getManifest().content_scripts?.[0]?.matches ?? []);

function reply(message: ExtMessage) {
  window.postMessage(message, window.location.origin);
}

/** Whether this page may use the extension, asking the user the first time. */
async function mayUse(): Promise<{ ok: true } | { ok: false; message: string }> {
  const status = await chrome.runtime.sendMessage<OriginCommand, OriginStatus>({ type: 'abs-origin-status' });
  if (!status || status.verdict === 'refused') {
    return { ok: false, message: 'This site is not one the extension is set up for.' };
  }
  if (status.verdict === 'allowed') return { ok: true };
  if (!(await askToApprove(PAGE_ORIGIN))) {
    return { ok: false, message: 'You did not allow this site to use the extension.' };
  }
  await chrome.runtime.sendMessage<OriginCommand>({ type: 'abs-origin-approve' });
  return { ok: true };
}

window.addEventListener('message', (event: MessageEvent) => {
  // A message that did not come from this very page, or that arrives on a page
  // the manifest does not list, is ignored without an answer.
  if (event.source !== window || event.origin !== PAGE_ORIGIN) return;
  if (!LISTED.includes(PAGE_ORIGIN)) return;
  const message = event.data as PageMessage | undefined;
  if (!message || message.source !== PAGE_SOURCE) return;

  if (message.type === 'ping') {
    reply({ source: EXT_SOURCE, type: 'pong', requestId: message.requestId, version: VERSION });
    return;
  }

  if (message.type === 'cancel') {
    void chrome.runtime.sendMessage(message);
    return;
  }

  if (message.type === 'generate') {
    void mayUse()
      .then(async (verdict): Promise<RunResponse> => {
        if (!verdict.ok) return { ok: false, code: 'cancelled', message: verdict.message };
        return chrome.runtime.sendMessage<PageMessage, RunResponse>(message);
      })
      .then((response) => {
        if (response?.ok) {
          reply({ source: EXT_SOURCE, type: 'result', requestId: message.requestId, text: response.text });
        } else {
          reply({
            source: EXT_SOURCE,
            type: 'error',
            requestId: message.requestId,
            code: response?.code ?? 'unknown',
            message: response?.message ?? 'The extension could not complete the request.',
          });
        }
      })
      .catch((error: unknown) => {
        reply({
          source: EXT_SOURCE,
          type: 'error',
          requestId: message.requestId,
          code: 'unknown',
          message: error instanceof Error ? error.message : 'The extension stopped responding.',
        });
      });
  }
});

// Progress pushed by the background worker while a request is in flight.
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'abs-forward') return;
  reply({
    source: EXT_SOURCE,
    type: 'progress',
    requestId: message.requestId,
    stage: message.stage,
  });
});
