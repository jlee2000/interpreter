import { createHistoryStore } from '../../../src/features/history/store';
import { createTextHistory } from '../../../src/features/text/history';

const store = createHistoryStore({ memoryOnly: true });
const text = createTextHistory({ store, warn: () => undefined });

// 1. Two replies without a thread: one "batch" session.
text.recordReply({ english: 'first private reply', reply: 'A', register: 'polite' }, null, 'ja');
text.recordReply({ english: 'second private reply', reply: 'B', register: 'polite' }, null, 'ja');
// 2. A Read result, then delete all history (what History "Delete all" does).
const readId = text.recordRead('text', { gist: 'a thread', messages: [{ speaker: 'them', original: 'X', english: 'x' }] }, 'ja');
await text.flush();
console.log('sessions before Delete all:', (await store.list()).length);
await store.clear();
console.log('sessions after Delete all:', (await store.list()).length);
// 3. One more reply within 30 minutes, and one reply with the deleted thread as context.
text.recordReply({ english: 'third reply', reply: 'C', register: 'polite' }, null, 'ja');
text.recordReply({ english: 'reply to the deleted thread', reply: 'D', register: 'polite' }, readId, 'ja');
await text.flush();
const after = await store.list();
console.log('sessions after two new replies:', after.length);
for (const s of after) {
  const full = await store.get(s.id);
  console.log(' -', s.title, '| entries:', full?.entries.map((e) => (e.type === 'reply' ? `reply:${e.english}` : e.type)).join(', '));
}
