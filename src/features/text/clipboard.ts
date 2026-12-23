/**
 * Clipboard access for Text mode.
 *
 * iPhone Safari allows clipboard writes only inside a tap, so `copyText` calls `writeText` before
 * any `await`. Reading needs the user to confirm a system "Paste" callout; when that is refused the
 * caller shows a hint to use the keyboard's own Paste instead.
 */

export type ClipboardContent =
  | { kind: 'images'; files: Blob[] }
  | { kind: 'text'; text: string }
  | { kind: 'empty' }
  | { kind: 'refused' };

export const PASTE_HINT =
  'This browser did not let the app read the clipboard. Tap and hold in the text box, then choose Paste.';

function isPermissionError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
}

/** Try `clipboard.read()` for an image (or text), then `readText()`. */
export async function readClipboard(): Promise<ClipboardContent> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (!clipboard) return { kind: 'refused' };

  if (typeof clipboard.read === 'function') {
    try {
      const items = await clipboard.read();
      const images: Blob[] = [];
      let text = '';
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith('image/'));
        if (imageType) {
          images.push(await item.getType(imageType));
        } else if (!text && item.types.includes('text/plain')) {
          text = await (await item.getType('text/plain')).text();
        }
      }
      if (images.length > 0) return { kind: 'images', files: images };
      if (text) return { kind: 'text', text };
    } catch (error) {
      // A refusal is final: asking again through readText() would show a second prompt.
      if (isPermissionError(error)) return { kind: 'refused' };
    }
  }

  if (typeof clipboard.readText === 'function') {
    try {
      const text = await clipboard.readText();
      return text ? { kind: 'text', text } : { kind: 'empty' };
    } catch {
      return { kind: 'refused' };
    }
  }
  return { kind: 'refused' };
}

/** Copy with a hidden textarea and `execCommand('copy')`, for browsers without the async API. */
export function copyWithTextarea(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.width = '1px';
  area.style.height = '1px';
  area.style.opacity = '0';
  area.style.fontSize = '16px'; // no zoom on iPhone
  document.body.appendChild(area);
  let ok: boolean;
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    area.remove();
    previousFocus?.focus();
  }
  return ok;
}

/** Copy text. Resolves true when it reached the clipboard. Call it directly from a tap handler. */
export function copyText(text: string): Promise<boolean> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      return clipboard.writeText(text).then(
        () => true,
        () => copyWithTextarea(text),
      );
    } catch {
      return Promise.resolve(copyWithTextarea(text));
    }
  }
  return Promise.resolve(copyWithTextarea(text));
}
