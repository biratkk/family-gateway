# Agent rules

1. Make small, focused commits often. Keep each commit to one logical change.
2. Work on a branch and open a pull request to merge into `main`. Never push directly to `main`.
3. Run end-to-end (E2E) tests for every change. Exercise the affected behavior through the full user flow. If you cannot run a test or it fails, report what is unverified. Do not assume it works.

## Code and UI

1. Use TypeScript for all code.
2. Write clean, readable, maintainable, and modular code.
3. Keep cyclomatic complexity low and follow the best practices of the language in use.
4. Do not write unnecessary comments.
5. Put imports at the top of each file.
6. Use React and shadcn/ui for the UI.
7. Do not use thick or curved left-edge borders or inset outlines as decoration. Use no border, a straight 1px left border, or a consistent border on all sides.
8. Do not use the word "ledger" in user-facing text, documentation, or comments.

## Model workflow

1. Use GPT-6.2 Sol for initial direction and final decisions, not routine implementation or detailed review.
2. Delegate implementation and detailed review to DeepSeek V4.1 Flash. Use OpenCode first and OpenRouter as a fallback.
3. After each implementation batch, use a separate DeepSeek agent to review the changes.
4. Send review findings to a DeepSeek implementation agent. Repeat implementation and independent review until material findings are resolved or blocked.
5. Return to Sol only after the DeepSeek review loop, or when a decision requires its judgment. Give Sol a concise summary of the results and open questions.
6. Report unresolved findings and unverified tests. Do not treat an agent's review or test report as independent verification unless it was independently checked.
