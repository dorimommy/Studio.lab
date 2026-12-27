# Contributing to Studio.lab

Thanks for taking the time to contribute to Studio.lab.

## Before you open an issue or PR

- Check existing [Issues](https://github.com/dorimommy/Studio.lab/issues) and [Discussions](https://github.com/dorimommy/Studio.lab/discussions) to avoid duplicates.
- For account, backend, authentication, or CSP security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of filing a public issue.
- Read [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and review the [Studio.lab License](../LICENSE) before submitting code.

## Local development

Requirements: Node.js and a Chromium-based browser (Chrome 116+ or compatible).

1. Fork and clone the repository.
2. Install dev dependencies (`esbuild` and `typescript`):
   ```bash
   npm install
   ```
3. Edit source files under `src/` and stylesheets under `styles/`. Do not edit generated `dist/` bundles by hand.
4. Rebuild and typecheck:
   ```bash
   node build/build.mjs
   node node_modules/typescript/bin/tsc --noEmit
   ```
5. Load the unpacked extension from the repository root in `chrome://extensions` (with **Developer mode** enabled), then reload the extension and refresh Google AI Studio tabs.

## Pull request guidelines

- Base pull requests on `stable-branch` unless asked otherwise.
- Keep each change focused on one bug fix, compatibility update, or feature.
- Do not commit generated `dist/` bundles; they are built locally via `node build/build.mjs` and packaged into release ZIPs.
- Verify behavior against a real Google AI Studio page when changing selectors, hooks, overlays, or styles, and record the **GAIS build ID** shown under **Settings → About**.
- Do not commit cookies, tokens, emails, account IDs, API keys, private chat contents, or local-only tooling files.
- Keep Manifest V3 CSP intact: no remotely loaded code, no inline scripts, and no unapproved external network requests.

## Reporting bugs & AI Studio breakages

Google AI Studio updates frequently and can change selectors or Ivy exports. When filing a report, please use the matching template under [Issues](https://github.com/dorimommy/Studio.lab/issues/new/choose) and include:

- Studio.lab version (`manifest.json` / **Settings → About**)
- GAIS build ID and hook statuses from **Settings → About → Live compatibility hooks**
- Browser and version
- Layout mode (Classic, Bubble, or New layout)
- Minimal reproduction steps and any console errors (redacted of personal data)
