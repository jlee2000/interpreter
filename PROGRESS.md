# Progress

Checklist for the run described in `WORK_ORDER.md`. Updated as work lands. After a context compaction: re-read `WORK_ORDER.md`, this file and `DECISIONS.md` before doing anything else.

Run started 2026-12-22 (evening, local time).

## Milestone 0: preflight

- [x] 0.1 Tool versions, `gh auth status`, `.env` key present, `say` Japanese voice, `afconvert`
- [x] 0.2 `git init`, repo-local noreply author, first commit
- [ ] 0.3 Public repository `interpreter` created, `origin` set, `main` pushed
- [ ] 0.4 Pages workflow, Pages enabled for Actions, placeholder deployed, HTTPS confirmed
- [ ] 0.5 One real Gemini text call, one Live translation session opened
- [ ] 0.6 Playwright with Chromium and WebKit installed
- [ ] 0.7 Subagent spawned, model recorded
- [ ] 0.8 Preflight line printed

### Preflight facts

- Tools: claude 2.1.355, node v22.19.0, npm 11.21.3, git 2.51.2, gh 2.106.0.
- `gh` is logged in with `repo` scope; git protocol is ssh.
- `.env` defines a non-empty `GEMINI_API_KEY` (39 characters, standard key shape). Value never printed.
- `say` voices: `Kyoko` (ja_JP) plus several other ja_JP voices; `Samantha` and others for en_US. `afconvert` at `/usr/bin/afconvert`.
- Subagent model env: `CLAUDE_CODE_SUBAGENT_MODEL=opus`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`.
- Subagent self-reported model: (pending)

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
