## Summary

<!-- What does this change and why? -->

## What it fixes

<!-- The observed behavior before the change, not only the code diff. -->

## Which stage

- [ ] Prevention (counting, soft limit, pre-emptive compaction)
- [ ] Recovery (compaction rung, identity rotation)
- [ ] Detection (recognizing a turn-cap error)
- [ ] Configuration and defaults
- [ ] Tests only
- [ ] Documentation only

## Checklist

- [ ] `npm run check && npm test` passes
- [ ] New behavior has a test; a bug fix has a regression test
- [ ] Fail-open preserved: every listener delegates with `next()` and cannot throw past its guard
- [ ] No custom session events appended, no turn ended, no session created
- [ ] If the recovery ladder changed, I stated which rung and why the other is unaffected
- [ ] No secrets, keys, or session contents in this PR
