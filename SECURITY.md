# Security

## Report a vulnerability

Use GitHub's private vulnerability reporting on this repository: Security, then "Report a vulnerability". Please do not open a public issue for a vulnerability.

The landing publishes the same contact at https://htmlgate.com/.well-known/security.txt (RFC 9116). It expires within a year; `test/site.test.ts` fails once it has, so renew `Expires` in `site/public/.well-known/security.txt` and deploy the landing.

Say what you found, how to reproduce it and which version or commit you tested. Never include a real token, a sign-in cookie or anyone's Share.

## What is in scope

- The Instance Worker (`src/`), the CLI (`packages/cli`), the landing (`site/`) and the setup scripts (`scripts/`).
- The executable security invariants this project relies on are enforced in `scripts/lint.mjs`, `formal/tla/`, and `scripts/mutate.mjs` (see [docs/security/AUDIT_REPORT.md](docs/security/AUDIT_REPORT.md) for residual race notes).

Each Operator runs their own Instance in their own Cloudflare account. A problem with one Instance's configuration belongs to its Operator; a problem in what setup configures belongs here.

## Supported versions

Only the latest release is supported.
