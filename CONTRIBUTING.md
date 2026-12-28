# Contributing to Hookvera

Thanks for your interest! Hookvera is a small, focused codebase — a great
place for a first backend contribution.

## Setup

```bash
cp .env.example .env
npm install
npm run dev
npm test
```

No database or Redis is needed for development: the in-memory store is the
default. The Prisma schema describes the production data model.

## Guidelines

- TypeScript strict mode; `npm run typecheck` must pass.
- Add or update tests for behavior changes; `npm test` must stay green.
- Keep the delivery semantics intact: signing format, backoff schedule, and
  dead-letter behavior are part of the public contract.
- One issue per pull request; reference the issue in the PR description.

## Good first issues

See ISSUES.md for issues labeled `good first issue`.
