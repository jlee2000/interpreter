// Builds the HTML page for one screenshot fixture from its spec and the shared stylesheet.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ChatItem, MessageItem, ScreenSpec } from './conversations';
import { isEmojiOnly } from './features';

const CSS = readFileSync(fileURLToPath(new URL('./chat.css', import.meta.url)), 'utf8');

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ICONS = {
  signal:
    '<svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>',
  wifi: '<svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 12 5.6 9.2a3.4 3.4 0 0 1 4.8 0z"/><path d="M8 5.2c1.9 0 3.6.7 4.9 1.9l-1.5 1.7A5.1 5.1 0 0 0 8 7.5a5.1 5.1 0 0 0-3.4 1.3L3.1 7.1A7.2 7.2 0 0 1 8 5.2z"/><path d="M8 0c3 0 5.9 1.1 8 3l-1.5 1.7A10 10 0 0 0 8 2.3a10 10 0 0 0-6.5 2.4L0 3a12.3 12.3 0 0 1 8-3z"/></svg>',
  battery:
    '<svg width="27" height="13" viewBox="0 0 27 13"><rect x="0.5" y="0.5" width="23" height="12" rx="3.5" fill="none" stroke="currentColor" opacity="0.45"/><rect x="2" y="2" width="17" height="9" rx="2"/><rect x="24.5" y="4.5" width="2" height="4" rx="1" opacity="0.45"/></svg>',
  back: '<svg class="back" viewBox="0 0 24 24"><path d="M15 4 7 12l8 8"/></svg>',
  call: '<svg viewBox="0 0 24 24"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"/></svg>',
  menu: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  plus: '<svg viewBox="0 0 28 28"><circle cx="14" cy="14" r="11"/><path d="M14 9v10M9 14h10"/></svg>',
  camera:
    '<svg viewBox="0 0 28 28"><path d="M4 9h4l2-3h8l2 3h4v13H4z"/><circle cx="14" cy="15" r="4"/></svg>',
  mic: '<svg viewBox="0 0 28 28"><rect x="10" y="4" width="8" height="13" rx="4"/><path d="M6 13a8 8 0 0 0 16 0M14 21v4"/></svg>',
};

interface RenderedRow {
  item: ChatItem;
  groupStart: boolean;
  groupEnd: boolean;
}

/** Marks the first and last message of each run from the same side, broken by separators. */
function groupRows(items: ChatItem[]): RenderedRow[] {
  return items.map((item, i) => {
    if (item.kind !== 'message') return { item, groupStart: false, groupEnd: false };
    const prev = items[i - 1];
    const next = items[i + 1];
    const sameAs = (other: ChatItem | undefined): boolean =>
      other !== undefined && other.kind === 'message' && other.side === item.side;
    return { item, groupStart: !sameAs(prev), groupEnd: !sameAs(next) };
  });
}

function renderMessage(
  spec: ScreenSpec,
  message: MessageItem,
  index: number,
  groupStart: boolean,
  groupEnd: boolean,
): string {
  const classes = ['row', message.side];
  if (groupStart) classes.push('group-start');
  if (groupEnd) classes.push('group-end');

  const big = spec.bigEmoji && isEmojiOnly(message.text);
  const bubble = `<div class="bubble${big ? ' big-emoji' : ''}" data-index="${index}" data-side="${message.side}">${escapeHtml(message.text)}</div>`;
  const time =
    spec.timestamps === 'beside' && message.time ? `<span class="time">${escapeHtml(message.time)}</span>` : '';

  const parts: string[] = [];
  if (message.side === 'them') {
    if (spec.avatars) parts.push(groupEnd ? '<div class="avatar"></div>' : '<div class="avatar-spacer"></div>');
    parts.push(bubble, time);
  } else {
    parts.push(time, bubble);
  }
  return `<div class="${classes.join(' ')}">${parts.join('')}</div>`;
}

export function renderScreen(spec: ScreenSpec): string {
  let messageIndex = 0;
  const rows = groupRows(spec.items)
    .map(({ item, groupStart, groupEnd }) => {
      if (item.kind === 'separator') {
        return spec.timestamps === 'separators' ? `<div class="separator">${escapeHtml(item.label)}</div>` : '';
      }
      return renderMessage(spec, item, messageIndex++, groupStart, groupEnd);
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=390, initial-scale=1">
<style>${CSS}</style>
</head>
<body class="theme-${spec.theme} scheme-${spec.scheme}" style="--font-size: ${spec.fontSize}px">
<div class="status"><span>${escapeHtml(spec.statusTime)}</span><span class="status-icons">${ICONS.signal}${ICONS.wifi}${ICONS.battery}</span></div>
<div class="top">${ICONS.back}<div class="contact-dot"></div><div class="label">${escapeHtml(spec.label)}</div><div class="actions">${ICONS.call}${ICONS.menu}</div></div>
<div class="messages anchor-${spec.anchor}">
${rows}
</div>
<div class="input">${ICONS.plus}${ICONS.camera}<div class="field">${escapeHtml(spec.placeholder)}</div>${ICONS.mic}</div>
<div class="home"></div>
</body>
</html>`;
}
