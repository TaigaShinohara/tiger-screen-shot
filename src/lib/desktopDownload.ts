// Where "Get the desktop app" goes.
//
// This fork has no published release yet, so the releases page can be empty.
// Sending a newcomer there is a dead end, so the button checks first and falls
// back to the build guide. One place, so the nine buttons never disagree.

import { openExternal } from '@/lib/desktop';
import { toast } from '@/hooks/use-toast';

export const DESKTOP_RELEASES_URL = 'https://github.com/TaigaShinohara/tiger-screen-shot/releases';
export const DESKTOP_BUILD_GUIDE_URL =
  'https://github.com/TaigaShinohara/tiger-screen-shot/blob/main/docs/DESKTOP.md#develop-and-build';
const LATEST_RELEASE_API =
  'https://api.github.com/repos/TaigaShinohara/tiger-screen-shot/releases/latest';

/** True when the repo has a published release. A failed check counts as "yes". */
export async function hasDesktopRelease(
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  try {
    const response = await fetchImpl(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    return response.status !== 404;
  } catch {
    // Offline or blocked: the releases page is still the best guess.
    return true;
  }
}

// Asked once, when the page loads. A browser opens a new tab only inside the
// click that asked for it, so the answer has to be known before the click.
let released: boolean | null = null;
if (typeof window !== 'undefined') {
  void hasDesktopRelease().then((answer) => {
    released = answer;
  });
}

export function openDesktopDownload(): void {
  if (released === false) {
    toast({
      title: 'No desktop download yet',
      description: 'Opening the guide to build it on your Mac or PC',
    });
    void openExternal(DESKTOP_BUILD_GUIDE_URL);
    return;
  }
  void openExternal(DESKTOP_RELEASES_URL);
}
