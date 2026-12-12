## Summary

<!-- Briefly describe what this PR changes and why. -->

Closes #

## Type of Change

- [ ] Bug fix
- [ ] New feature / enhancement
- [ ] Documentation / contributor experience
- [ ] Refactor / tests / CI

## Verification

<!-- List the exact commands you ran and their actual results. Remember: process/socket fixtures are not Minecraft gameplay proof. -->

- [ ] `npm run typecheck`
- [ ] `npm run test:core`
- [ ] Targeted desktop/UI checks (if `apps/desktop/` changed): `<!-- e.g. npm run check:desktop -->`

## Safety & Architecture Checklist

- [ ] `src/core/` remains free of Electron imports; renderer has no Node.js access.
- [ ] Any new/changed IPC methods are validated in `src/core/ipc-policy.ts` and allowlisted in `apps/desktop/preload.cts`.
- [ ] Ownership fencing, revision preservation, and fail-closed defaults are intact.
- [ ] Tests use loopback sockets and disposable scratch directories only (no live profiles, personal paths, or secrets).
- [ ] Relevant documentation (`README.md`, `docs/`, or `CONTRIBUTING.md`) has been updated if behavior changed.
