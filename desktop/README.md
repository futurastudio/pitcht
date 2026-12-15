# Desktop release guide

Pitcht opens [the hosted app](https://app.pitcht.us) in an Electron window. The app needs an internet connection. Offer the web link while desktop releases await verification. Never tell users to override an operating system warning.

## Local checks

Use Node 24 and a clean checkout on macOS. The commands below download the pinned toolchain and both versions of Electron. Local test bundles have an ad hoc signature and stay under the ignored `dist/desktop-smoke/` folder. They cannot establish publisher trust.

```sh
npm ci --ignore-scripts
npm test
npm run desktop:smoke -- arm64
npm run desktop:smoke -- x64
npm run desktop:check
```

Each smoke run builds an unpacked app for one CPU. It checks the app ID, both version fields, architecture, media prompts, code signature and embedded archive metadata. The archive must contain exactly the two compiled modules and the desktop manifest. The build stops if it collects the web application's dependencies.

The last command loads the native architecture's packaged code in Electron. A temporary profile, intercepted HTTPS requests, synthetic content and a mocked system browser keep the check separate from user data. It checks isolation, popup and navigation restrictions, checkout routing and manual recovery. Both mock downloads are canceled before writing. It never requests access to a microphone or camera. It does not test the platform installer.

## Prepare signing

Configure the following GitHub environments **before creating a version tag**. Restrict deployments to reviewed `v*` tags and enable required reviewers. Limit who can push version tags and inspect the tagged commit, workflow and lockfile before allowing a job to access signing secrets. Keep the certificate, private key and passwords out of the checkout, issue tracker, build logs and chat. The build does not need production web, database, AI or billing credentials.

| Environment | GitHub secrets | GitHub variables |
| --- | --- | --- |
| `desktop-macos` | `CSC_LINK` (single-line base64 of an encrypted Developer ID Application P12 including the private key), `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` | `APPLE_TEAM_ID` (ten characters) |
| `desktop-windows` | `AZURE_CLIENT_SECRET` | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `SIGNING_ENDPOINT`, `SIGNING_ACCOUNT`, `SIGNING_PROFILE`, `SIGNING_PUBLISHER` |

- For [Apple distribution](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), use the team that owns the signing identity and can submit to the notary service. The build requires a hardened, signed and notarized app inside a signed, separately notarized disk image. It checks both tickets, the timestamp, the team, Gatekeeper and the copy inside the mounted image.
- The Windows configuration assumes [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/overview) with a public trust profile. Scope the signing identity to that profile. Set the regional endpoint to the HTTPS URL under `codesigning.azure.net` and the publisher to the exact certificate common name. Run PowerShell 7.4 or later with the Windows SDK. The verifier checks the app architecture, both versions, the expected publisher, embedded signatures and trusted timestamps via Authenticode and [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool). Another signing provider would require changing this configuration and repeating the trust tests.

## Release and rollback

1. Confirm the reviewed workflow is on the commit being tagged. Never tag an older checkout that still publishes automatically. The desktop version lives in `desktop/app.json`. The tag must equal `v` plus that exact stable version. Use a fresh version higher than the last published release. The web package version has no effect on installer versions.
2. Once release approval is in place, the tag triggers separate macOS arm64, macOS x64 and Windows x64 builds. Missing signing configuration stops the build. Electron Builder cannot publish. Only the final job has repository write permission, and it prepares a draft containing exactly three installers and `SHA256SUMS`. GitHub Actions artifacts on a public repository may be visible to signed-in users even while a release is a draft. Only verified signed files are uploaded.
3. Verify all checksums. Test actual downloaded files on a clean Apple Silicon Mac, Intel Mac and Windows machine. Check the publisher prompt, first launch, upgrade, uninstall, email sign-in, browser handoff, permission denial, recovery and replay. Run capture only with a consenting tester and synthetic account. Confirm Google sign-in continues in the browser. No desktop session is transferred. Payment tests require an isolated sandbox environment.
4. Publish only after a separate human review. If a problem appears, stop promotion and point users to the web app. Withdraw the affected assets with release-owner approval and fix forward with a new tag. Never silently replace an existing download or direct users back to unsigned builds.

## Recording behavior

The wrapper does not expose native file access. The hosted recording flow saves the account copy to private storage, and it offers a user-selected recovery download after a failed upload. Only the interview page can request camera and microphone access. The code does not erase files left on a device by an older installer.
