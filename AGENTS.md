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

