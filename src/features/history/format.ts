import type {
  ConversationMode,
  EngineKind,
  HistorySession,
  LanguageCode,
  Register,
  Speaker,
} from '../../contracts';
import { languageByCode } from '../../config/languages';

/** Labels and dates shared by the History screen and the Markdown export. */

const pad = (value: number): string => String(value).padStart(2, '0');

/** `2026-12-22 21:30`, local time. Unambiguous in any locale. */
export function formatDateTime(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `21:30:05`, local time. */
export function formatClock(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** `2026-12-22-2130`, for file names. */
export function fileStamp(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** Short time for the list, in the device's locale. */
export function formatListTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function startOfDay(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Grouping key for a day in local time. */
export function dayKey(at: number): number {
  return startOfDay(at);
}

/** `Today`, `Yesterday`, or a locale date. */
export function dayHeading(at: number, now: number = Date.now()): string {
  const day = startOfDay(at);
  const today = startOfDay(now);
  if (day === today) return 'Today';
  const yesterday = startOfDay(new Date(today).setDate(new Date(today).getDate() - 1));
  if (day === yesterday) return 'Yesterday';
  const sameYear = new Date(day).getFullYear() === new Date(today).getFullYear();
  return new Date(day).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function kindLabel(kind: HistorySession['kind']): string {
  return kind === 'conversation' ? 'Conversation' : 'Text';
}

export function modeLabel(mode: ConversationMode): string {
  return mode === 'two-way' ? 'Two-way' : 'Listen';
}

export function engineLabel(engine: EngineKind): string {
  return engine === 'live' ? 'Live' : 'Standard';
}

export function registerLabel(register: Register): string {
  return register.charAt(0).toUpperCase() + register.slice(1);
}

export function speakerLabel(speaker: Speaker): string {
  if (speaker === 'them') return 'Them';
  if (speaker === 'me') return 'Me';
  return 'Unknown';
}

/** `Japanese (日本語)`, or the code itself for a language that is no longer configured. */
export function languageLabel(code: LanguageCode): string {
  const language = languageByCode(code);
  if (!language) return code.toUpperCase();
  return language.nativeName && language.nativeName !== language.name
    ? `${language.name} (${language.nativeName})`
    : language.name;
}

/** `EN → JA`. */
export function directionLabel(source: LanguageCode, target: LanguageCode): string {
  return `${source.toUpperCase()} → ${target.toUpperCase()}`;
}

export function entryCountLabel(count: number): string {
  return count === 1 ? '1 entry' : `${count} entries`;
}
