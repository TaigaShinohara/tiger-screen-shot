import { originOfUrl } from './origins';

/**
 * The one-time question: may this site use the extension.
 *
 * It is drawn by the bridge, inside the page, because a service worker has no
 * UI of its own. The page it asks about is the page it is drawn on, so the
 * answer cannot be about some other site. Three things keep the page from
 * answering for the user:
 *
 *  - the dialog lives in a closed shadow root, so page script holds no handle
 *    on its buttons;
 *  - only a click the browser itself produced counts (`isTrusted`), and a
 *    script's `.click()` or dispatched event is not one;
 *  - the answer is stored by the background worker, which takes the origin from
 *    the sender it can see, never from the message.
 */

let asking: Promise<boolean> | null = null;
/** After a "Not now", the page is left alone until it is reloaded. */
let declined = false;

export function askToApprove(origin: string): Promise<boolean> {
  if (declined) return Promise.resolve(false);
  if (asking) return asking;
  asking = new Promise<boolean>((resolve) => {
    const host = document.createElement('div');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        dialog { font: 14px/1.5 system-ui, sans-serif; max-width: 420px; padding: 20px 22px; border: 1px solid #888; border-radius: 10px; color: #111; background: #fff; }
        dialog::backdrop { background: rgba(0, 0, 0, 0.45); }
        h1 { font-size: 16px; margin: 0 0 8px; }
        p { margin: 0 0 10px; }
        code { font-family: ui-monospace, monospace; word-break: break-all; }
        .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
        button { font: inherit; padding: 6px 14px; border-radius: 6px; border: 1px solid #888; background: #f2f2f2; cursor: pointer; }
        button.allow { background: #111; color: #fff; border-color: #111; }
      </style>
      <dialog>
        <h1>Let this site use your AI accounts?</h1>
        <p><code id="origin"></code></p>
        <p>It will be able to send prompts and screenshots to the assistants you are signed in to, such as Claude, ChatGPT and Gemini, and read their replies. Allow only a site you run yourself or trust.</p>
        <div class="row"><button id="no">Not now</button><button id="yes" class="allow">Allow this site</button></div>
      </dialog>`;
    (root.getElementById('origin') as HTMLElement).textContent = origin;
    const dialog = root.querySelector('dialog') as HTMLDialogElement;

    let settled = false;
    const finish = (answer: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      dialog.close();
      host.remove();
      if (!answer) declined = true;
      asking = null;
      resolve(answer);
    };
    const click = (answer: boolean) => (event: Event) => {
      if (event.isTrusted) finish(answer);
    };
    root.getElementById('yes')!.addEventListener('click', click(true));
    root.getElementById('no')!.addEventListener('click', click(false));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    const timer = setTimeout(() => finish(false), 120_000);

    document.documentElement.appendChild(host);
    dialog.showModal();
  });
  return asking;
}

export function thisPageOrigin(): string | null {
  return originOfUrl(window.location.href);
}
