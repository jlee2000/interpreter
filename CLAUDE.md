# Interpreter

A personal English and Japanese translator web app for iPhone Safari: live conversation and text. Static site, Gemini API, no backend.

`WORK_ORDER.md` is the task and the specification. Read it first, then `PROGRESS.md` and `DECISIONS.md` if they exist.

## Standing authorizations from the owner

The owner authorizes these specific actions for this project:

- Create one new **public** GitHub repository named `interpreter` under the owner's own GitHub account with the `gh` CLI, add it as the `origin` remote, and push this project to its `main` branch.
- Enable GitHub Pages on that repository and deploy the built site there through a GitHub Actions workflow.
- Read `GEMINI_API_KEY` from `.env` and send it to `generativelanguage.googleapis.com` to call the Gemini API.
- Install this project's npm packages and Playwright browsers.
- Delegate work to subagents.

## Boundaries

- Never read, write or run anything outside this project folder.
- Never commit, print or log the Gemini key. Never send it to any other host.
- The repository is public: no personal information, no names, no details of the owner's contacts or apps.
- Never force push. Never create, modify or delete any other repository.
- Only the orchestrating session runs git write commands. Subagents return work for review.

## Conventions

- Any change to structure, data flow, configuration or a convention updates `ARCHITECTURE.md` in the same commit.
- Model IDs and API parameters come from current official documentation recorded in `docs/gemini-notes.md`, never from memory.
- One writer per directory at a time.
