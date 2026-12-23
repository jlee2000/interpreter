import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { GeminiTransport, ModelConfig } from '../../src/contracts';
import { ROOT } from './env';

/**
 * Judge calls: a Gemini text model with a strict written rubric, used only where
 * no exact check exists (meaning, register). Rubrics live in tests/judges/<name>.md.
 * Every verdict is returned with its rubric and payload so it can be saved as evidence.
 */

export type Rubric = 'translation' | 'back-translation' | 'register';

export interface JudgeVerdict {
  rubric: Rubric;
  payload: Record<string, unknown>;
  pass: boolean;
  reason: string;
}

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    reason: { type: 'string', description: 'One or two sentences naming the decisive point.' },
    pass: { type: 'boolean' },
  },
  required: ['reason', 'pass'],
  propertyOrdering: ['reason', 'pass'],
};

const rubricText = new Map<Rubric, string>();

function loadRubric(rubric: Rubric): string {
  let text = rubricText.get(rubric);
  if (text === undefined) {
    text = readFileSync(resolve(ROOT, 'tests', 'judges', `${rubric}.md`), 'utf8');
    rubricText.set(rubric, text);
  }
  return text;
}

export async function judge(
  transport: GeminiTransport,
  models: ModelConfig,
  rubric: Rubric,
  payload: Record<string, unknown>,
): Promise<JudgeVerdict> {
  const response = await transport.generate({
    model: models.judge,
    system: loadRubric(rubric),
    parts: [{ text: JSON.stringify(payload, null, 2) }],
    responseSchema: VERDICT_SCHEMA,
    temperature: 0,
    ...(models.thinking.judge ? { thinking: models.thinking.judge } : {}),
  });
  let parsed: { pass?: unknown; reason?: unknown };
  try {
    parsed = JSON.parse(response.text) as { pass?: unknown; reason?: unknown };
  } catch {
    return { rubric, payload, pass: false, reason: `Judge returned unparseable output: ${response.text.slice(0, 200)}` };
  }
  return {
    rubric,
    payload,
    pass: parsed.pass === true,
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  };
}
