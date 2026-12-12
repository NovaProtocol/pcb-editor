<!--
Thanks for the PR. Keep it to one change where you can — it's easier to review
and easier to revert.
-->

## What and why

<!-- What this changes, and the reason behind it. The diff already shows the what. -->

Closes #

## How it was tested

<!-- Manual steps, new tests, or both. -->

## Checklist

- [ ] `npm run check` passes (typecheck + unit tests), and `npm --prefix desktop run check` (the app's typecheck, tests and build)
- [ ] Added or updated tests for the behaviour this changes
- [ ] Ran `npm --prefix desktop run test:e2e` if this touches bundling, workers, the 3D view or saving
- [ ] Ran `npm run examples` and committed the JSON if this changes a template,
      a part, a footprint, the router or the pours
- [ ] No unrelated reformatting in the diff
