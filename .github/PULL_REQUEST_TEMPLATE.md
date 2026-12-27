## Summary

<!-- Describe what changed and why. -->

## Linked Issue

<!-- e.g., Fixes #123 -->

## Affected Areas

- [ ] Fast Chat Opening / Rendering (`src/main/`)
- [ ] Chat tools / Modern Web Chat (`src/features/chat/`)
- [ ] Settings / Profiles / UI Cleaner (`src/features/settings/`)
- [ ] Export (`src/features/export/`)
- [ ] Themes / Market / Account (`src/features/theme/`, `src/pages/`, `src/background/`)
- [ ] Styles (`styles/`)
- [ ] Docs / GitHub templates

## Verification

- [ ] Rebuilt `dist/` via `node build/build.mjs`
- [ ] Passed typecheck via `node node_modules/typescript/bin/tsc --noEmit`
- [ ] Verified live on Google AI Studio (GAIS build ID: `...`)
- [ ] Confirmed no cookies, tokens, emails, API keys, private chats, or local-only files are included
- [ ] Preserved Manifest V3 CSP (no remote code or inline scripts)
