# Build the OpenYak alpha for macOS

[Download the DMG or ZIP](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.3) for a Mac with Apple silicon running macOS 13 or later. The app is ad hoc signed and has not been notarized by Apple. macOS may prevent the downloaded app from opening. To build from source, follow the steps below.

## Build and verify

Use an Apple silicon Mac with Xcode Command Line Tools, native arm64 Node.js 26, and Rust 1.90 or newer. If you use mise, run `mise install` for the [pinned versions](../mise.toml).

From the repository root, run the following commands. Building and testing require no Codex sign-in.

```sh
npm ci
npm run package:mac
npm run test:package
(cd app/release && shasum -a 256 -c SHA256SUMS)
```

For a signed local preview, run `npm run package:mac -- --preview`. This prints a new app path under `app/release/team-live-*/` without replacing earlier builds or publishing archives. Pass this path to `node app/scripts/packaged-mac-smoke.mjs` to test the preview. The preview uses the same profile as other packaged alpha builds. Avoid running two versions against the same profile. Voice calls use the bundled Codex app server and WebRTC. Live voice requires network access, a Codex login with Live access and microphone permission.

The [packager](../app/scripts/package-mac.mjs) writes these files under `app/release/`.

| File | Use |
| --- | --- |
| `mac-arm64/OpenYak.app` | Run the app locally or test the bundle. |
| `OpenYak-<version>-mac-arm64.dmg` | Open the disk image and drag OpenYak to Applications. |
| `OpenYak-<version>-mac-arm64.zip` | Extract the same app bundle. |
| `SHA256SUMS` | Check the DMG and ZIP against their build-time hashes. |

### Sign and notarize for distribution

By default the packager uses an ad hoc signature, which only suits the Mac that built the app. To distribute a build, use a Developer ID Application certificate and [`asc`](https://github.com/rudrankriyam/App-Store-Connect-CLI) with an App Store Connect API key in the keychain (`asc auth status`).

```sh
OPENYAK_SIGN_IDENTITY="Developer ID Application: <name> (<team>)" npm run package:mac -- --notarize
```

This signs OpenYak with the hardened runtime and keeps OpenAI's signature on the Codex files. It sends the app and then the disk image to Apple, waits for each result, attaches the tickets and checks both with Gatekeeper. The [entitlements](../app/scripts/entitlements.plist) allow JIT compilation and the microphone. CI builds stay ad hoc signed because the repository stores no certificate.

The build verifies the signature and disk image. The [smoke test](../app/scripts/packaged-mac-smoke.mjs) copies the app outside the checkout, starts it with isolated OpenYak and Codex profiles, and checks the bundled CLI and Rust core. It creates a project in English, checks that Maya and Alex join automatically, sends the lead a message, checks a team call, and switches the interface to Simplified Chinese. After a restart it verifies the language, project, team, and reply.

The test uses the bundled Codex CLI with a local model fixture. Live sign-in, provider availability, and model quality are outside its scope.

## Sign in and choose a language

OpenYak uses your existing Codex sign-in. Starting with 2.0.0-alpha.2, select **Sign in with ChatGPT** when prompted, complete sign-in in the browser, then return to your draft and send it. For terminal sign-in with this build, run the bundled CLI below. For alpha.1 or alpha.2, remove the `out/` segment from the path.

```sh
/Applications/OpenYak.app/Contents/Resources/app/out/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex login
```

New profiles start in English. Choose **Settings → Language → 简体中文** to switch immediately. Existing Bot names, roles, and messages stay as written.

## Local profiles

The packaged app keeps its projects and preferences in `~/Library/Application Support/OpenYak Alpha/`, separate from the development app. To try a fresh profile, launch the installed app from Terminal.

```sh
OPENYAK_DATA_DIR="$(mktemp -d)" /Applications/OpenYak.app/Contents/MacOS/OpenYak
```

This changes only the OpenYak data directory. The app still uses your normal Codex configuration and account. Use `npm run test:package` for a fully isolated test.
