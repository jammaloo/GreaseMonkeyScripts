# GreaseMonkey Scripts

Userscripts for my work at WorkTango. Install with a userscript manager such as
[Tampermonkey](https://www.tampermonkey.net/) or
[Violentmonkey](https://violentmonkey.github.io/).

## Scripts

### GithubReviewHelper (`GithubReviewHelper.user.js`)

Runs on KazooHR pull request pages (`https://github.com/KazooHR/*/pull/*`) —
including when you reach one by clicking through GitHub's single-page
navigation rather than loading it directly.

#### Copy PR summary

On every tab of a pull request, adds a copy icon next to the PR title. Clicking
it copies a two-line summary to the clipboard:

```
S&I: send dedicated Courier templates for import outcomes (+259, -38)
https://github.com/KazooHR/pulse-web/pull/2801
```

This is the format to paste into the **#eng-pr-review-request** Slack channel
when asking for a review — the line counts up front let reviewers judge how big
a job they're picking up.

The link is always the canonical PR URL, so it stays clean even when you copy
from `/files` or `/commits`. If GitHub hasn't rendered the line counts yet, the
title and link are still copied, without the `(+x, -y)` part.

#### Auto-mark files as viewed

Activates on the "Files changed" diff (`/files` or `/changes`).

- Adds a **Review Helper Settings** link in the bottom-right corner.
- Clicking it opens a configuration panel with:
  - **Automatically mark test files as viewed** + a list of test file patterns.
  - **Automatically mark generated files as viewed** + a list of generated file
    patterns.
- Patterns are one regex per line, matched against each file's path. Invalid
  regexes are skipped (with a console warning).
- Matching files are automatically checked as "Viewed" in the diff, including
  files that load in lazily as you scroll.

Defaults:

| Setting                   | Patterns                                  |
| ------------------------- | ----------------------------------------- |
| Test file patterns        | `\.test\.jsx?$`, `\.test\.tsx?$`          |
| Generated file patterns   | `yarn\.lock$`                             |
