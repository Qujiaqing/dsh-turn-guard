# Security Policy

## Scope

`dsh-turn-guard` runs inside the DeepSeek Harness host process. It reads model
request failures, counts model calls, and rewrites outgoing HTTP request headers
for sessions it has rotated.

The plugin:

- makes **no network requests** of its own
- reads and writes **no files** at runtime
- collects and transmits **no telemetry**
- stores **no secrets** — it never touches API keys, credentials, or prompts

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report privately through GitHub's [Security Advisories](https://github.com/Qujiaqing/dsh-turn-guard/security/advisories/new)
for this repository.

Please include:

- the DSH version and Node version
- the configuration in effect (`cordis.patch.yml` `config` block, with any secrets
  removed)
- a description of the impact and, if possible, a reproducer

You can expect an acknowledgement within a few days. Please allow time for a fix
before public disclosure.

## Specific classes worth reporting

- **Header injection.** Rotation writes `session_id`, `x-session-id`, and
  `x-client-request-id`. A value that could smuggle extra headers or break header
  framing would be a real vulnerability.
- **Identity collision.** Two different DSH sessions deriving the same rotation
  token would merge conversations on the provider side. The hash is 32-bit FNV-1a;
  collisions are possible in principle and worth reporting if you can construct one
  in practice.
- **Counter manipulation.** Any path that lets a remote party cause unbounded
  compactions or rotations would be a denial-of-service vector against the host.
- **Fail-open bypass.** Any input that makes a listener throw past its `guard`
  clause, instead of delegating with `next()`.

## Supported versions

The latest released minor version receives security fixes.