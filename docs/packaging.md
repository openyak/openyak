# Build the OpenYak alpha for macOS

[Download the DMG or ZIP](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.2) for a Mac with Apple silicon running macOS 13 or later. The app is ad hoc signed and has not been notarized by Apple. macOS may prevent the downloaded app from opening. To build from source, follow the steps below.

## Build and verify

Use an Apple silicon Mac with Xcode Command Line Tools, native arm64 Node.js 26, and Rust 1.90 or newer. If you use mise, run `mise install` for the [pinned versions](../mise.toml).

From the repository root, run the following commands. Building and testing require no Codex sign-in.

```sh
npm ci
npm run package:mac
npm run test:package
(cd app/release && shasum -a 256 -c SHA256SUMS)
```

The [packager](../app/scripts/package-mac.mjs) writes these files under `app/release/`.

| File | Use |
| --- | --- |
| `mac-arm64/OpenYak.app` | Run the app locally or test the bundle. |
| `OpenYak-<version>-mac-arm64.dmg` | Open the disk image and drag OpenYak to Applications. |
| `OpenYak-<version>-mac-arm64.zip` | Extract the same app bundle. |
| `SHA256SUMS` | Check the DMG and ZIP against their build-time hashes. |

The build verifies the local signature and disk image. The [smoke test](../app/scripts/packaged-mac-smoke.mjs) copies the app outside the checkout, starts it with isolated OpenYak and Codex profiles, and checks the bundled CLI and Rust core. It creates a project in English, checks that Maya and Alex join automatically, sends the lead a message, and switches the interface to Simplified Chinese. After a restart it verifies the language, project, team, and reply.

The test uses the bundled Codex CLI with a local model fixture. Live sign-in, provider availability, and model quality are outside its scope.

## Sign in and choose a language

OpenYak uses your existing Codex sign-in. Starting with 2.0.0-alpha.2, select **Sign in with ChatGPT** when prompted, complete sign-in in the browser, then return to your draft and send it. For older releases, run the bundled CLI in Terminal and follow its prompts. You can skip a global CLI installation.

```sh
/Applications/OpenYak.app/Contents/Resources/app/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex login
```

New profiles start in English. To switch languages, select **OpenYak settings → Language → 简体中文**, then quit OpenYak with **⌘Q** and reopen it. Existing Bot names, roles, and messages stay as written.

## Local profiles

The packaged app keeps its projects and preferences in `~/Library/Application Support/OpenYak Alpha/`, separate from the development app. To try a fresh profile, launch the installed app from Terminal.

```sh
OPENYAK_DATA_DIR="$(mktemp -d)" /Applications/OpenYak.app/Contents/MacOS/OpenYak
```

This changes only the OpenYak data directory. The app still uses your normal Codex configuration and account. Use `npm run test:package` for a fully isolated test.
