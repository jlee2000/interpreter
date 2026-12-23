# Decisions

Choices made during the unattended run, each with what, why and the alternative. Newest at the bottom; `REPORT.md` re-orders them by consequence.

## D-001: commit author name is the GitHub login

- **What:** the repo-local `user.name` is set to the GitHub login and `user.email` to the GitHub noreply address.
- **Why:** the repository is public and must not contain the owner's name. Commit metadata is part of the repository, and the machine's global git name may be a real name.
- **Alternative:** keep the global git name. Rejected because it could publish a real name in every commit.

## D-002: Live model is `gemini-4-live-translate`, not the preview ID in the work order

- **What:** the Live engine targets `gemini-4-live-translate`. The work order named `gemini-3.5-live-translate-preview`.
- **Why:** Google's Live translation page, read on 2026-12-22, names `gemini-4-live-translate` as the stable model and says it replaces the preview ID with no other code changes. Both IDs reached `setupComplete` with this key during preflight. A stable ID is less likely to be switched off. The work order says docs are the truth.
- **Alternative:** keep the preview ID. Rejected because a retired preview would break the app with no code change on our side. The ID lives in one config file, so switching back is a one-line edit.

## D-003: TypeScript 6.0, not 7

- **What:** TypeScript is pinned to `~6.0.3`.
- **Why:** `typescript-eslint` 8.77 declares `typescript <6.1.0` as its peer range, and lint is part of AT-9.
- **Alternative:** TypeScript 7 with lint running on an unsupported compiler. Rejected: an unsupported pairing is a likely source of false lint failures.

## D-004: the Gemini SDK client is always created with `apiVersion: 'v1beta'`

- **What:** every `GoogleGenAI` client sets `httpOptions: { apiVersion: 'v1beta' }`.
- **Why:** in preflight, `ai.live.connect` with default options failed the WebSocket handshake with HTTP 404, and the same call with `v1beta` set explicitly connected. The docs examples set it explicitly too.
- **Alternative:** a hand-written WebSocket client. Kept in reserve: `scripts/preflight-live-raw.mjs` proves the raw route works if the SDK stops working in the browser.
