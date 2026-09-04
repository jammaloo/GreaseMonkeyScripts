// ==UserScript==
// @name         Github Review Helper
// @namespace    https://github.com/KazooHR
// @version      1.3.0
// @description  Automatically mark test and generated files as viewed on KazooHR pull request reviews.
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
    //    container, the path lives on a `[data-file-path]` element, and the
    //    "Viewed" toggle is a `button[...MarkAsViewedButton-module...]` whose
    //    state is reflected by `aria-pressed`.
    //  - the classic view: `[data-tagsearch-path]` / `copilot-diff-entry`
    //    containers with an `input.js-reviewed-checkbox` toggle.
    // We support both, preferring the new markup and falling back to the old.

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
        const nameEl = container.querySelector('h3[class*="DiffFileHeader-module__file-name"]');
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
        // New React UI: a button whose pressed state tracks "viewed".
        const button = container.querySelector('button[class*="MarkAsViewedButton-module"]');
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

    let lastUrl = null;
    let lastPullRequest = null;

    function syncToCurrentPage() {
        const pr = currentPullRequest();
        if (pr !== lastPullRequest) {
            // Different PR (or none): the remembered paths no longer apply.
            lastPullRequest = pr;
            autoMarked.clear();
        }

        if (isDiffPage()) {
            injectStyle();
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
