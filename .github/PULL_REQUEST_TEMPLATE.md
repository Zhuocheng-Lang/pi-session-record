## What changed

<!-- One or two sentences. Link the issue this closes, if there is one. -->

## Why

<!-- The behaviour that was wrong or missing. Paste the failing output when this fixes a bug. -->

## Verification

<!-- The commands you ran, and the result. -->

```sh
npm run verify
```

## Checklist

- [ ] `npm run verify` passes locally.
- [ ] A test covers the change, and it fails without it.
- [ ] `CHANGELOG.md` has an entry under `[Unreleased]`.
- [ ] `README.md` and `README.zh-CN.md` are updated together when user-facing behaviour changed.
- [ ] `docs/design/` and `docs/design/zh-CN/` stay heading-for-heading aligned when a contract changed.
- [ ] New files under `src/` carry `SPDX-License-Identifier: MPL-2.0`.
- [ ] The change is licensed under MPL-2.0 and contains no incompatible third-party code.
