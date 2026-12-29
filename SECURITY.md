# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in OpenYak, please report it responsibly.

**Email:** [support@waxis.org](mailto:support@waxis.org)

Please include:
- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

**Do not** open a public GitHub issue for security vulnerabilities.

## Response Timeline

- **Acknowledgment:** within 48 hours
- **Initial assessment:** within 7 days
- **Fix or mitigation:** depends on severity, typically within 30 days

## How OpenYak Handles Your Data

This section describes OpenYak 2. Version 1 is on the `legacy/v1` branch.

- **No OpenYak account and no telemetry.** OpenYak has no server that receives your
  projects, messages or usage. Logs and crash dumps stay on your Mac.
- **Projects, chats and deliveries** are stored in the app's profile folder. They are
  not encrypted by OpenYak.
- **The model provider receives what a Bot works with.** Prompts, files that a Bot
  reads and call audio go to the provider through the bundled Codex CLI and your own
  sign-in. The provider's terms and retention rules apply.
- **Sign-in data** stays with the Codex CLI. OpenYak does not store provider keys.
- **Bots work on a copy** of a linked folder. OpenYak has no sandbox of its own. It
  relies on the runtime's restrictions, the permission you give each Bot and your
  approval of individual requests.
- **Local CLI access** is off until you turn it on. It listens only on this computer
  and needs the key in the private access file.

## Supported Versions

| Version | Supported |
|---------|-----------|
| Latest release | ✅ |
| Previous minor | Best effort |
| Older | ❌ |

We recommend always using the [latest release](https://github.com/openyak/openyak/releases/latest).

## Scope

The following are in scope for security reports:

- Local file access vulnerabilities (unauthorized read/write)
- Data leakage to unintended third parties
- A Bot acting without a required permission or approval
- One project or Bot reading another's private chats or files
- Web content or a delivered file running code in the app
- Bypass of the local CLI access key or of the shared browser's authorization

Out of scope:

- Vulnerabilities in third-party model provider APIs
- Social engineering attacks
- Denial of service against local application
