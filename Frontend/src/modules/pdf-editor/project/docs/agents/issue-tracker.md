# Issue tracker: Local Markdown

Issues and specifications for this repository live as Markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The feature specification is `.scratch/<feature-slug>/spec.md`.
- Implementation issues use one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`.
- Triage state is recorded as a `Status:` line near the top of each issue file.
- Comments and conversation history append to the bottom of the file under `## Comments`.

## Publishing and lookup

When an engineering skill says to publish to the issue tracker, create the requested file under `.scratch/<feature-slug>/`, creating directories as needed. When it references a ticket, read the referenced path directly.
