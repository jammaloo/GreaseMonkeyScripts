# GreaseMonkey Scripts

Userscripts for my work at WorkTango. Install with a userscript manager such as
[Tampermonkey](https://www.tampermonkey.net/) or
[Violentmonkey](https://violentmonkey.github.io/).

## Scripts

### GithubReviewHelper (`GithubReviewHelper.user.js`)

Runs on KazooHR pull request pages (`https://github.com/KazooHR/*/pull/*`),
activating itself on the "Files changed" diff (`/files` or `/changes`) —
including when you reach it by clicking through GitHub's single-page
navigation rather than loading it directly.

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
