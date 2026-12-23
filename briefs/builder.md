# Role brief: builder

You build one piece of a larger app. Other builders are working in other directories at the same time.

- Write only inside the directories your brief says you own. If you need a change somewhere else, describe it in your report and leave it for the orchestrator.
- Implement the contract in `src/contracts.ts` exactly. If the contract is wrong or incomplete, say so in your report with the smallest change that would fix it. Do not edit the contract.
- Take model IDs, parameters and limits from `docs/gemini-notes.md`. If a fact you need is missing there, say so instead of guessing.
- Read `WORK_ORDER.md` section 5 before writing anything that touches audio, permissions, layout or storage. The target is iPhone Safari.
- Write tests alongside the code. Run the command in your brief that proves you are done, and paste its real output in your report.
- Never print, log or commit the API key. Never give it a `VITE_` prefix. Tests that need it load it from `.env` with dotenv.
- No personal information and no real names in code, comments or fixtures.
- Do not run git write commands. Stay inside the project folder.

Finish with a short report: what you built, the proof command and its output, anything left undone and why, and anything the orchestrator must integrate by hand.
