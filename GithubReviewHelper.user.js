// ==UserScript==
// @name         Github Review Helper
// @namespace    https://github.com/KazooHR
// @version      1.4.3
// @description  Automatically mark test and generated files as viewed on KazooHR pull request reviews, and copy a PR summary to the clipboard.
// @author       James Freeman
// @match        https://github.com/KazooHR/*/pull/*
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    /* ------------------------------------------------------------------ *
     * Configuration
     * ------------------------------------------------------------------ */

    const STORAGE_KEY = 'github-review-helper-settings';

    const DEFAULT_SETTINGS = {
        autoMarkTestFiles: true,
        testFilePatterns: ['\\.test\\.jsx?$', '\\.test\\.tsx?$'].join('\n'),
        autoMarkGeneratedFiles: true,
        generatedFilePatterns: ['yarn\\.lock$'].join('\n'),
    };

    /* ------------------------------------------------------------------ *
     * Storage (GM_* with localStorage fallback)
     * ------------------------------------------------------------------ */

    const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';

    function loadSettings() {
        let raw;
        try {
            raw = hasGM
                ? GM_getValue(STORAGE_KEY, null)
                : localStorage.getItem(STORAGE_KEY);
        } catch (e) {
            raw = null;
        }
        if (!raw) {
            return { ...DEFAULT_SETTINGS };
        }
        try {
            return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
        } catch (e) {
            return { ...DEFAULT_SETTINGS };
        }
    }

    function saveSettings(settings) {
        const raw = JSON.stringify(settings);
        try {
            if (hasGM) {
                GM_setValue(STORAGE_KEY, raw);
            } else {
                localStorage.setItem(STORAGE_KEY, raw);
            }
        } catch (e) {
            console.error('[ReviewHelper] Failed to save settings', e);
        }
    }

    let settings = loadSettings();

    /* ------------------------------------------------------------------ *
     * Pattern matching
     * ------------------------------------------------------------------ */

    // Turn a single user-supplied line into a RegExp. Lines are treated as
    // plain regexes; invalid ones are skipped with a console warning.
    function lineToRegExp(line) {
        const trimmed = line.trim();
        if (!trimmed) return null;
        try {
            return new RegExp(trimmed);
        } catch (e) {
            console.warn('[ReviewHelper] Ignoring invalid pattern:', line, e);
            return null;
        }
    }

    function compilePatterns(text) {
        return (text || '')
            .split('\n')
            .map(lineToRegExp)
            .filter(Boolean);
    }

    function pathMatchesAny(path, regexes) {
        return regexes.some((re) => re.test(path));
    }

    /* ------------------------------------------------------------------ *
     * Marking files as viewed
     * ------------------------------------------------------------------ */

    // Remember which paths we've already auto-marked so the user can manually
    // un-view a file without us immediately re-checking it.
    const autoMarked = new Set();

    // GitHub ships two different "Files changed" UIs:
    //  - the new React diff view: each file is a `div[...diffTargetable...]`
    //    container, the path lives on a `[data-file-path]` element or the
    //    file-name heading, and the "Viewed" toggle is a button whose state is
    //    reflected by `aria-pressed`.
    //  - the classic view: `[data-tagsearch-path]` / `copilot-diff-entry`
    //    containers with an `input.js-reviewed-checkbox` toggle.
    // We support both, preferring the new markup and falling back to the old.
    //
    // The React view's class names are generated and GitHub shortens them from
    // time to time (`DiffFileHeader-module__file-name__abc` became
    // `file-name__8GKEHg`, and the viewed button's own module class went away
    // entirely), so match on the stable part of the name or on the accessible
    // name rather than on a whole generated class.

    function getFileContainers() {
        const els = new Set();
        document
            .querySelectorAll(
                'div[class*="diffTargetable"], [data-tagsearch-path], copilot-diff-entry, .file.js-file'
            )
            .forEach((el) => els.add(el));
        return Array.from(els);
    }

    // GitHub wraps file paths in invisible bidi / zero-width marks for correct
    // rendering of paths; strip them so patterns match the raw path.
    function cleanPath(text) {
        // Zero-width spaces/joiners, LRM/RLM, bidi embeddings/overrides,
        // word joiner, bidi isolates, and BOM.
        return (text || '')
            .replace(/[​-‏‪-‮⁠⁦-⁩﻿]/g, '')
            .trim();
    }

    function getPathForContainer(container) {
        // Preferred: the explicit attribute (present on files that render the
        // "expand all lines" button).
        const pathEl = container.querySelector('[data-file-path]');
        if (pathEl) {
            const p = pathEl.getAttribute('data-file-path');
            if (p) return p;
        }
        // New React UI fallback: the file-name heading in the diff header. This
        // is present for *every* rendered file, including collapsed ones that
        // omit the data-file-path button. For renames it holds "old → new"; we
        // take the last path segment (the new name).
        // `[class*="file-name"]` matches both the current `file-name__8GKEHg`
        // and the older `DiffFileHeader-module__file-name__...`.
        const nameEl = container.querySelector('h3[class*="file-name"]');
        if (nameEl) {
            const codes = nameEl.querySelectorAll('code');
            const text = codes.length
                ? codes[codes.length - 1].textContent
                : nameEl.textContent;
            const p = cleanPath(text);
            if (p) return p;
        }
        // Classic UI fallbacks.
        return (
            container.getAttribute('data-tagsearch-path') ||
            container.getAttribute('data-file-path') ||
            container.getAttribute('data-path') ||
            null
        );
    }

    // Returns { el, isViewed } for the per-file "Viewed" toggle, or null.
    function findViewedToggle(container) {
        // New React UI: a button whose pressed state tracks "viewed". It no
        // longer carries a class of its own, so go by its accessible name,
        // which is "Viewed" once pressed and "Not Viewed" before that.
        const button =
            container.querySelector('button[class*="MarkAsViewedButton-module"]') ||
            Array.from(container.querySelectorAll('button[aria-pressed]')).find((el) =>
                /^(not\s+)?viewed$/i.test((el.getAttribute('aria-label') || '').trim())
            );
        if (button) {
            return { el: button, isViewed: button.getAttribute('aria-pressed') === 'true' };
        }

        // Classic UI: the dedicated checkbox.
        const checkbox = container.querySelector('input.js-reviewed-checkbox');
        if (checkbox) {
            return { el: checkbox, isViewed: checkbox.checked };
        }

        // Last resort: a checkbox whose label text says "Viewed".
        for (const label of container.querySelectorAll('label')) {
            if (/viewed/i.test(label.textContent || '')) {
                const input =
                    label.querySelector('input[type="checkbox"]') ||
                    (label.getAttribute('for') &&
                        container.querySelector(`#${label.getAttribute('for')}`));
                if (input) return { el: input, isViewed: input.checked };
            }
        }
        return null;
    }

    function shouldMark(path) {
        if (settings.autoMarkTestFiles &&
            pathMatchesAny(path, compilePatterns(settings.testFilePatterns))) {
            return true;
        }
        if (settings.autoMarkGeneratedFiles &&
            pathMatchesAny(path, compilePatterns(settings.generatedFilePatterns))) {
            return true;
        }
        return false;
    }

    function markViewedFiles() {
        for (const container of getFileContainers()) {
            const path = getPathForContainer(container);
            if (!path || autoMarked.has(path)) continue;
            if (!shouldMark(path)) continue;

            const toggle = findViewedToggle(container);
            if (!toggle) continue;

            autoMarked.add(path);
            if (!toggle.isViewed) {
                toggle.el.click();
            }
        }
    }

    /* ------------------------------------------------------------------ *
     * Observe the page for lazily-loaded files
     * ------------------------------------------------------------------ */

    let debounceTimer = null;
    function scheduleMark() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(markViewedFiles, 300);
    }

    function startObserving() {
        const observer = new MutationObserver(() => {
            // Mutations are also our cheapest signal that an SPA navigation
            // has happened, so re-check the URL before doing any marking.
            handleUrlChange();
            // React re-renders the pull request header (for instance when
            // moving between tabs), which throws our button away.
            if (currentPullRequest()) scheduleCopyButton();
            if (isDiffPage()) scheduleMark();
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    /* ------------------------------------------------------------------ *
     * SPA navigation
     * ------------------------------------------------------------------ *
     * GitHub is a single-page app: moving between the Conversation, Commits
     * and Files-changed tabs swaps the DOM and rewrites the URL without ever
     * reloading the document, so the userscript only runs once — on whichever
     * page happened to load first. We therefore match the whole pull-request
     * URL and activate/deactivate ourselves as the URL changes.
     */

    // The diff lives at /pull/<n>/files or /pull/<n>/changes (optionally
    // followed by a commit range, e.g. /files/abc123..def456).
    function isDiffPage() {
        return /\/pull\/\d+\/(files|changes)(\/|$)/.test(location.pathname);
    }

    // Identifies the pull request itself, e.g. "/KazooHR/pulse-web/pull/2808".
    function currentPullRequest() {
        const match = location.pathname.match(/^\/[^/]+\/[^/]+\/pull\/\d+/);
        return match ? match[0] : null;
    }

    // Just its number, e.g. "2808".
    function currentPullRequestNumber() {
        const pr = currentPullRequest();
        const match = pr && pr.match(/(\d+)$/);
        return match ? match[1] : null;
    }

    let lastUrl = null;
    let lastPullRequest = null;

    function syncToCurrentPage() {
        const pr = currentPullRequest();
        if (pr !== lastPullRequest) {
            // Different PR (or none): the remembered paths no longer apply.
            lastPullRequest = pr;
            autoMarked.clear();
            removeCopyButton();
        }

        injectStyle();

        // The copy button belongs on every tab of a pull request, not just
        // the diff.
        if (pr) {
            ensureCopyButton();
        } else {
            removeCopyButton();
        }

        if (isDiffPage()) {
            buildLauncher();
            scheduleMark();
        } else {
            closePanel();
            removeLauncher();
        }
    }

    function handleUrlChange() {
        if (location.href === lastUrl) return;
        lastUrl = location.href;
        syncToCurrentPage();
    }

    function startWatchingUrl() {
        // Back/forward, plus GitHub's own navigation events.
        window.addEventListener('popstate', handleUrlChange);
        window.addEventListener('turbo:load', handleUrlChange);
        window.addEventListener('pjax:end', handleUrlChange);
        // pushState navigations fire no event of their own, and the mutation
        // observer can miss a swap that produces no body mutations, so poll
        // as a cheap backstop.
        setInterval(handleUrlChange, 400);
    }

    /* ------------------------------------------------------------------ *
     * Copy PR summary button
     * ------------------------------------------------------------------ *
     * Puts a copy icon next to the pull request title. Clicking it copies
     *
     *     <title> (+<additions>, -<deletions>)
     *     <pull request url>
     *
     * GitHub currently ships two pull request headers, and which one you get
     * depends on both the tab and the UI rollout:
     *  - the React header, with the line counts rendered next to the diff
     *    squares.
     *  - the classic header: `h1.gh-header-title` wrapping a
     *    `bdi.js-issue-title`, with the counts in `#diffstat`.
     * Nothing about the React header's markup has held still: its classes and
     * attributes are generated, and two rounds of renaming have already taken
     * the button away with them (`PullRequestHeader-module__inlineTitle__czbud`
     * and `data-component="PH_Title"` became `inlineTitle__2vo_uR` and
     * `data-component="Heading"`; then the title's own `.markdown-title` -- a
     * hand-written class we had treated as permanent -- became the generated
     * `markdownTitle__jQX53G`).
     *
     * So key off the pull request itself rather than off any markup: the URL
     * says which number we're on, and every header GitHub has shipped puts
     * that number in the heading. Class-based lookups stay as a fast path, but
     * nothing depends on one any more.
     */

    const COPY_BUTTON_ID = 'grh-copy';

    const COPY_ICON =
        '<svg aria-hidden="true" height="16" width="16" viewBox="0 0 16 16" fill="currentColor">' +
        '<path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path>' +
        '<path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path>' +
        '</svg>';

    const CHECK_ICON =
        '<svg aria-hidden="true" height="16" width="16" viewBox="0 0 16 16" fill="currentColor">' +
        '<path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path>' +
        '</svg>';

    function findTitleHeading() {
        // The classic header is unambiguous, so take it when it's there.
        const classic = document.querySelector('h1.gh-header-title');
        if (classic) return classic;

        // Otherwise, the heading that names this pull request. The classic
        // header shows the number next to the title and the React one keeps it
        // in a screen-reader span, so matching the number from the URL finds
        // the right <h1> without trusting a single class name.
        const number = currentPullRequestNumber();
        if (number) {
            const namesThisPullRequest = new RegExp('#' + number + '(?!\\d)');
            const matches = Array.from(document.querySelectorAll('h1'))
                .filter((heading) => namesThisPullRequest.test(heading.textContent || ''));
            // Prefer the page header's own heading, in case a sticky or
            // condensed header ever repeats the number in a heading of its own.
            const inPageHeader = matches.find((heading) =>
                heading.closest('[class*="PageHeader"]')
            );
            if (inPageHeader) return inPageHeader;
            if (matches.length) return matches[0];
        }

        // Last resort, for a heading that somehow omits the number: the page
        // header's own <h1>.
        return document.querySelector('[class*="PageHeader"] h1');
    }

    function getPullRequestTitle(heading) {
        // `markdownTitle` is the current generated class, `markdown-title` the
        // hand-written one it replaced.
        const titleEl = heading.querySelector('[class*="markdownTitle"], [class*="markdown-title"]');
        if (titleEl) return titleEl.textContent.trim().replace(/\s+/g, ' ');
        // Fallback, and the thing that actually makes a rename survivable: the
        // heading itself, minus the screen-reader text, our own button, and the
        // trailing "#1234".
        const clone = heading.cloneNode(true);
        clone.querySelectorAll('.sr-only, svg, button').forEach((el) => el.remove());
        return clone.textContent.replace(/#\d+\s*$/, '').trim().replace(/\s+/g, ' ');
    }

    // "+259" / "-38" / "−38" (the classic diffstat uses a real minus
    // sign) -> "259" / "38". Returns null unless the sign matches, which keeps
    // us from mistaking some other number on the page for a diff count.
    function parseCount(text, sign) {
        const match = (text || '').trim().match(/^([+−-])\s*([\d,]+)$/);
        if (!match) return null;
        if ((match[1] === '+') !== (sign === '+')) return null;
        return match[2].replace(/,/g, '');
    }

    function formatChanges(additions, deletions) {
        return `(+${additions}, -${deletions})`;
    }

    // The page header, which is the only part of the page whose diffstat is the
    // pull request's total: in the React diff view every file row renders its
    // own, worded identically.
    function findPageHeader() {
        const heading = findTitleHeading();
        if (!heading) return null;
        // Mind the doubled name. The heading's nearest `[class*="PageHeader"]`
        // ancestor is the inner `PageHeader-TitleArea`, which holds the title
        // but not the counts; `PageHeader-PageHeader` is the whole header.
        return heading.closest('[class*="PageHeader-PageHeader"], .gh-header') ||
            heading.parentElement;
    }

    // The whole-PR diffstat, e.g. "(+259, -38)", or null when it isn't on the
    // page.
    function getLineChanges() {
        // Classic header: <span id="diffstat">+259 −38 ...</span>.
        const diffstat = document.querySelector('#diffstat');
        if (diffstat) {
            const match = diffstat.textContent
                .replace(/\s+/g, ' ')
                .match(/\+\s*([\d,]+)\s*[−-]\s*([\d,]+)/);
            if (match) {
                return formatChanges(match[1].replace(/,/g, ''), match[2].replace(/,/g, ''));
            }
        }

        const header = findPageHeader();
        if (!header) return null;

        // React header: a screen-reader summary beside the diff squares. Only
        // its position tells it apart from a file row's own summary — both now
        // read "Lines changed: 8 additions & 4 deletions" (file rows used to
        // say "12 changes: ..."), so scoping to the header is what makes this
        // the pull request's total and not the first file's.
        for (const el of header.querySelectorAll('.sr-only')) {
            const match = (el.textContent || '')
                .match(/([\d,]+)\s+additions?\s*&\s*([\d,]+)\s+deletions?/i);
            if (match) {
                return formatChanges(match[1].replace(/,/g, ''), match[2].replace(/,/g, ''));
            }
        }

        // Last resort: the two coloured counts themselves, which always sit
        // next to each other.
        const added = header.querySelectorAll(
            'span[class*="fgColor-success"], span[class*="color-fg-success"]'
        );
        for (const el of added) {
            const additions = parseCount(el.textContent, '+');
            if (!additions) continue;
            const deletions = el.nextElementSibling &&
                parseCount(el.nextElementSibling.textContent, '-');
            if (deletions) return formatChanges(additions, deletions);
        }

        return null;
    }

    function pullRequestUrl() {
        const pr = currentPullRequest();
        return pr ? location.origin + pr : location.href;
    }

    // Built at click time rather than at insertion time, because the title and
    // the diffstat can both arrive (or change) after the header renders.
    function buildSummary(heading) {
        const title = getPullRequestTitle(heading);
        const changes = getLineChanges();
        return `${changes ? `${title} ${changes}` : title}\n${pullRequestUrl()}`;
    }

    async function copyToClipboard(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) {
            // Permission denied or a non-secure context; try the old way.
        }
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        let copied = false;
        try {
            copied = document.execCommand('copy');
        } catch (e) {
            copied = false;
        }
        textarea.remove();
        return copied;
    }

    let copyResetTimer = null;

    async function onCopyClick(event) {
        event.preventDefault();
        event.stopPropagation();

        const button = event.currentTarget;
        const heading = findTitleHeading();
        if (!heading) return;

        const copied = await copyToClipboard(buildSummary(heading));
        if (!copied) {
            console.error('[ReviewHelper] Failed to copy the PR summary');
            return;
        }

        button.innerHTML = CHECK_ICON;
        button.classList.add('grh-copied');
        clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
            button.innerHTML = COPY_ICON;
            button.classList.remove('grh-copied');
        }, 1500);
    }

    function ensureCopyButton() {
        const heading = findTitleHeading();
        if (!heading) return;

        const existing = document.getElementById(COPY_BUTTON_ID);
        if (existing) {
            // Still in the live header: nothing to do. Otherwise the header was
            // re-rendered underneath us and we need a fresh button.
            if (existing.parentElement === heading) return;
            existing.remove();
        }

        const label = 'Copy PR title, line count and link';
        const button = document.createElement('button');
        button.id = COPY_BUTTON_ID;
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', label);
        button.innerHTML = COPY_ICON;
        button.addEventListener('click', onCopyClick);

        const titleEl = heading.querySelector('.markdown-title');
        if (titleEl) {
            titleEl.insertAdjacentElement('afterend', button);
        } else {
            heading.appendChild(button);
        }
    }

    function removeCopyButton() {
        clearTimeout(copyResetTimer);
        const existing = document.getElementById(COPY_BUTTON_ID);
        if (existing) existing.remove();
    }

    let copyButtonTimer = null;
    function scheduleCopyButton() {
        clearTimeout(copyButtonTimer);
        copyButtonTimer = setTimeout(ensureCopyButton, 150);
    }

    /* ------------------------------------------------------------------ *
     * Settings panel UI
     * ------------------------------------------------------------------ */

    const STYLE = `
        #grh-launcher {
            position: fixed;
            bottom: 12px;
            right: 16px;
            z-index: 9998;
            font-size: 12px;
            color: #57606a;
            background: rgba(255, 255, 255, 0.9);
            border: 1px solid #d0d7de;
            border-radius: 6px;
            padding: 4px 10px;
            cursor: pointer;
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
            user-select: none;
        }
        #grh-launcher:hover { color: #0969da; border-color: #0969da; }

        #grh-overlay {
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.4);
            z-index: 9999;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        #grh-panel {
            background: #fff;
            color: #1f2328;
            width: 520px;
            max-width: 92vw;
            max-height: 88vh;
            overflow-y: auto;
            border-radius: 8px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
            font-size: 14px;
            line-height: 1.5;
        }
        #grh-panel header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 16px 20px;
            border-bottom: 1px solid #d0d7de;
        }
        #grh-panel header h2 { margin: 0; font-size: 16px; }
        #grh-panel .grh-body { padding: 16px 20px; }
        #grh-panel .grh-row { margin-bottom: 18px; }
        #grh-panel label.grh-check {
            display: flex;
            align-items: center;
            gap: 8px;
            font-weight: 600;
            cursor: pointer;
        }
        #grh-panel textarea {
            width: 100%;
            box-sizing: border-box;
            margin-top: 6px;
            min-height: 72px;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 12px;
            padding: 8px;
            border: 1px solid #d0d7de;
            border-radius: 6px;
            resize: vertical;
        }
        #grh-panel .grh-hint { color: #57606a; font-size: 12px; margin: 4px 0 0; }
        #grh-panel footer {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            padding: 12px 20px;
            border-top: 1px solid #d0d7de;
        }
        #grh-panel button {
            padding: 5px 14px;
            border-radius: 6px;
            border: 1px solid #d0d7de;
            cursor: pointer;
            font-size: 14px;
        }
        #grh-panel button.grh-primary {
            background: #1f883d;
            border-color: rgba(31, 35, 40, 0.15);
            color: #fff;
        }
        #grh-close { background: none; border: none; font-size: 20px; cursor: pointer; color: #57606a; }

        /* Colours follow GitHub's own theme variables so the button works in
           light, dark and dimmed modes; the literals are only a fallback. */
        #grh-copy {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            vertical-align: middle;
            margin: 0 8px;
            padding: 4px;
            border: 0;
            border-radius: 6px;
            background: transparent;
            line-height: 0;
            cursor: pointer;
            color: var(--fgColor-muted, var(--color-fg-muted, #59636e));
        }
        #grh-copy:hover {
            color: var(--fgColor-accent, var(--color-accent-fg, #0969da));
            background: var(--bgColor-neutral-muted, var(--color-neutral-muted, rgba(129, 139, 152, 0.12)));
        }
        #grh-copy.grh-copied,
        #grh-copy.grh-copied:hover {
            color: var(--fgColor-success, var(--color-success-fg, #1a7f37));
            background: transparent;
        }
    `;

    function injectStyle() {
        if (document.getElementById('grh-style')) return;
        const style = document.createElement('style');
        style.id = 'grh-style';
        style.textContent = STYLE;
        document.head.appendChild(style);
    }

    function buildLauncher() {
        if (document.getElementById('grh-launcher')) return;
        const launcher = document.createElement('div');
        launcher.id = 'grh-launcher';
        launcher.textContent = 'Review Helper Settings';
        launcher.addEventListener('click', openPanel);
        document.body.appendChild(launcher);
    }

    function removeLauncher() {
        const existing = document.getElementById('grh-launcher');
        if (existing) existing.remove();
    }

    function openPanel() {
        closePanel();

        const overlay = document.createElement('div');
        overlay.id = 'grh-overlay';
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closePanel();
        });

        overlay.innerHTML = `
            <div id="grh-panel" role="dialog" aria-modal="true">
                <header>
                    <h2>Review Helper Settings</h2>
                    <button id="grh-close" title="Close" aria-label="Close">&times;</button>
                </header>
                <div class="grh-body">
                    <div class="grh-row">
                        <label class="grh-check">
                            <input type="checkbox" id="grh-auto-test">
                            Automatically mark test files as viewed
                        </label>
                        <textarea id="grh-test-patterns" spellcheck="false"></textarea>
                        <p class="grh-hint">Test File Patterns &mdash; one regex per line.</p>
                    </div>
                    <div class="grh-row">
                        <label class="grh-check">
                            <input type="checkbox" id="grh-auto-generated">
                            Automatically mark generated files as viewed
                        </label>
                        <textarea id="grh-generated-patterns" spellcheck="false"></textarea>
                        <p class="grh-hint">Generated File Patterns &mdash; one regex per line.</p>
                    </div>
                </div>
                <footer>
                    <button id="grh-cancel">Cancel</button>
                    <button id="grh-save" class="grh-primary">Save</button>
                </footer>
            </div>
        `;

        document.body.appendChild(overlay);

        // Populate current values.
        overlay.querySelector('#grh-auto-test').checked = settings.autoMarkTestFiles;
        overlay.querySelector('#grh-test-patterns').value = settings.testFilePatterns;
        overlay.querySelector('#grh-auto-generated').checked = settings.autoMarkGeneratedFiles;
        overlay.querySelector('#grh-generated-patterns').value = settings.generatedFilePatterns;

        overlay.querySelector('#grh-close').addEventListener('click', closePanel);
        overlay.querySelector('#grh-cancel').addEventListener('click', closePanel);
        overlay.querySelector('#grh-save').addEventListener('click', () => {
            settings = {
                autoMarkTestFiles: overlay.querySelector('#grh-auto-test').checked,
                testFilePatterns: overlay.querySelector('#grh-test-patterns').value,
                autoMarkGeneratedFiles: overlay.querySelector('#grh-auto-generated').checked,
                generatedFilePatterns: overlay.querySelector('#grh-generated-patterns').value,
            };
            saveSettings(settings);
            closePanel();
            // Re-evaluate immediately with the new settings.
            scheduleMark();
        });
    }

    function closePanel() {
        const existing = document.getElementById('grh-overlay');
        if (existing) existing.remove();
    }

    /* ------------------------------------------------------------------ *
     * Init
     * ------------------------------------------------------------------ */

    function init() {
        startObserving();
        startWatchingUrl();
        handleUrlChange();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
