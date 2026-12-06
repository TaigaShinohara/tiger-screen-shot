# Open Screenshot Generator companion extension

This extension lets the web editor use a Claude, ChatGPT, Gemini, Copilot, DeepSeek, Qwen, or Perplexity account you are signed into. It passes the editor's prompt and screenshots to the assistant and returns the reply.

The desktop app has this built in. You only need the extension for the web editor.

## Why an extension is needed (on the web)

A web page cannot use your session on another site. The extension can do that after you grant it access. Without it, you can still use your account by copying the prompt into a chat and pasting the reply back into the editor.

## What it does, and what it does not

The extension opens the assistant in a background tab, sends the prompt and screenshots, and returns the reply text. It does not read your cookies, API tokens, or other conversations.

## Install (unpacked)

1. From the repository root, run:

   ```bash
   npm install
   npm run build:extension
   ```

2. Open `chrome://extensions` or `edge://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose this `extension/` folder.
5. Sign in to the assistant you want to use, then reload the Open Screenshot Generator tab.

The **Free, use my account** tab should say **Companion extension connected**.

## Which sites may use it

A page that can reach the extension can have a prompt run in the assistants you are signed in to and read the answer. So the extension answers only the sites listed in `content_scripts[0].matches` in `manifest.json`, and that list is the only list: both the page bridge and the background worker read it back from the manifest.

- `editor.openscrgen.app` and `openscrgen.app` work as soon as the extension is installed.
- Every other listed site (`localhost:9002`, `127.0.0.1:9002`, and this fork's GitHub Pages site) shows a dialog the first time it asks: **Let this site use your AI accounts?** The answer is stored per origin. The dialog only accepts a real click, and the background worker checks the sender's origin again before it runs anything.
- A wildcard such as `https://*.github.io/*` is never listed, because it would cover every page anybody publishes there.

The extension also refuses a request with an unknown provider, more than 12 images, an image that is not a picture data URL, or a prompt over 400,000 characters, and runs at most three requests at a time.

## Running against your own deployment

Add your site's exact origin to `content_scripts[0].matches` (for example `https://example.com/*`, never a wildcard host), then reload the extension. The first request from that site asks for your approval. To take an approval back, open the extension's service worker console and run `chrome.storage.local.remove('approvedOrigins')`.

## Checking a change

The extension is its own package, so the root `npm run typecheck` skips it. Check it with its own configuration:

```bash
npx tsc -p extension/tsconfig.json
npm run build:extension
```

## When a site redesigns

The extension finds controls on each assistant site with selectors in [webAdapters.ts](../src/lib/ai/webAdapters.ts). A site redesign can break those selectors. Until they are updated, use the manual copy and paste option in the editor. Claude, ChatGPT, and Gemini are the tested adapters; the others may need adjustments.
