# Progress

Checklist for the run described in `WORK_ORDER.md`. Updated as work lands. After a context compaction: re-read `WORK_ORDER.md`, this file and `DECISIONS.md` before doing anything else.

Run started 2026-12-22 (evening, local time).

## Milestone 0: preflight

- [x] 0.1 Tool versions, `gh auth status`, `.env` key present, `say` Japanese voice, `afconvert`
- [x] 0.2 `git init`, repo-local noreply author, first commit
- [x] 0.3 Public repository `interpreter` created, `origin` set, `main` pushed
- [x] 0.4 Pages workflow, Pages enabled for Actions, placeholder deployed, HTTPS confirmed
- [x] 0.5 One real Gemini text call, one Live translation session opened
- [x] 0.6 Playwright with Chromium and WebKit installed
- [x] 0.7 Subagent spawned, model recorded
- [x] 0.8 Preflight line printed

### Preflight facts

- Tools: claude 2.1.355, node v22.19.0, npm 11.21.3, git 2.51.2, gh 2.106.0.
- `gh` is logged in with `repo` scope; git protocol is ssh.
- `.env` defines a non-empty `GEMINI_API_KEY` (39 characters, standard key shape). Value never printed.
- `say` voices: `Kyoko` (ja_JP) plus several other ja_JP voices; `Samantha` and others for en_US. `afconvert` at `/usr/bin/afconvert`.
- Subagent model env: `CLAUDE_CODE_SUBAGENT_MODEL=opus`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`.
- Subagent self-reported model: Opus 5.5, ID `claude-opus-5-5` (an Opus model, as required).
- Repository: `https://github.com/jlee2000/interpreter` (public), `origin` over ssh, `main` pushed.
- Pages: enabled with `build_type=workflow`; placeholder deployed by run 51233034906; `https://jlee2000.github.io/interpreter/` answers HTTP 200 over HTTPS.
- Gemini text call: `gemini-3.8-flash` answered (about 6 s). Model choice for the app is the researcher's job in Milestone 1.
- Gemini Live: the SDK's `ai.live.connect` with default client options failed the WebSocket handshake with HTTP 404. With `httpOptions: { apiVersion: 'v1beta' }` it reaches `setupComplete` in under 1 s. A raw WebSocket to the documented v1beta URL also works.
- Live model: the docs page now names `gemini-4-live-translate` (stable) as the replacement for `gemini-3.5-live-translate-preview`. Both IDs reach `setupComplete` with this key today. See D-002.
- Playwright 1.66.1 with Chromium and WebKit installed.
- Preflight line printed: `PREFLIGHT PASSED: safe to leave. URL: https://jlee2000.github.io/interpreter/`

## Milestone 1: foundations

- [ ] Researcher: `docs/gemini-notes.md`
- [ ] `src/contracts.ts`
- [ ] App scaffold (Vite, React, TypeScript), lint, typecheck, unit test harness
- [ ] Response cache
- [ ] Fixture generators and fixtures (audio, screenshots, text sets)
- [ ] `npm run verify` skeleton

## Milestone 2: Text mode (AT-1, AT-2, AT-3)

## Milestone 3: Conversation, Standard engine (AT-4, AT-6)

## Milestone 4: Conversation, Live engine (AT-5)

## Milestone 5: shell (AT-8)

## Milestone 6: verification sweep (AT-7, AT-9, AT-10)

## Milestone 7: documents, tag `v1.0.0`

## Fix-loop log (feeds the REPORT scorecard)

| Milestone | Loop | What failed | Who fixed |
|---|---|---|---|
