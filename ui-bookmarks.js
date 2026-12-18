// ui-bookmarks.js
// Universal DM Field Bookmarks & Campaign To-Do Reminder System for AdventureJournal.
// Allows the DM to drop a titled, date-stamped bookmark inside ANY text field,
// Universal Zen Editor field, or Codex/Quest/Calendar modal, manage reminders in a
// filterable To-Do modal, and jump straight back to the exact view, tab, modal,
// text box, and cursor position.

import { updateDerivedState, reRender } from './state.js';
import { saveCampaign, notify } from './firebase-manager.js';

let bookmarksInitialized = false;
let activeFocusedField = null;
let lastTrackedField = null;
let activeTodoFilter = 'open'; // 'open' | 'completed' | 'all'

// ============================================================================
// 1. HELPER UTILITIES & DM PERMISSION CHECKS
// ============================================================================

/**
 * Returns true only when the current user is the DM of an active campaign
 * and is currently inside that campaign (not on the Lobby/Home screen).
 */
function isDmActive() {
    const state = window.appData;
    const camp = state?.activeCampaign;
    return Boolean(camp && camp._isDM && state.currentView !== 'home');
}

/**
 * Escapes HTML special characters to prevent markup corruption or XSS.
 */
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Safe CSS.escape wrapper for older browsers.
 */
function safeCssEscape(val) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(String(val));
    }
    return String(val).replace(/([^\w-])/g, '\\$1');
}

/**
 * Formats a concise human-readable date & time stamp for each bookmark.
 */
function formatBookmarkDateStamp(dateObj = new Date()) {
    try {
        const datePart = dateObj.toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
        const timePart = dateObj.toLocaleTimeString(undefined, {
            hour: 'numeric',
            minute: '2-digit'
        });
        return `${datePart} • ${timePart}`;
    } catch (_e) {
        return new Date().toISOString().slice(0, 16).replace('T', ' ');
    }
}

/**
 * Injects minimal CSS animations and styles for the floating pill, field badges,
 * and golden jump-to highlight flash.
 */
function injectBookmarkStyles() {
    if (typeof document === 'undefined' || document.getElementById('aj-bookmark-styles')) return;
    const style = document.createElement('style');
    style.id = 'aj-bookmark-styles';
    style.textContent = `
        .aj-bookmark-float-pill {
            position: fixed;
            z-index: 25000;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 10px;
            font-size: 10px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            color: #fef3c7;
            background: #1c1917;
            border: 1px solid #d97706;
            border-radius: 9999px;
            box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45);
            cursor: pointer;
            transition: transform 0.15s ease, background-color 0.15s ease;
        }
        .aj-bookmark-float-pill:hover {
            background: #7f1d1d;
            border-color: #f59e0b;
            transform: translateY(-1px);
        }
        .aj-field-bookmark-badge {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 2px 8px;
            margin-bottom: 4px;
            max-width: 100%;
            font-size: 10px;
            font-weight: 700;
            color: #92400e;
            background: #fef3c7;
            border: 1px solid #f59e0b;
            border-radius: 3px;
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
            cursor: pointer;
            transition: background-color 0.15s ease;
        }
        .aj-field-bookmark-badge:hover {
            background: #fde68a;
            color: #78350f;
        }
        .aj-field-bookmark-badge span {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        @keyframes ajBookmarkFlash {
            0%   { box-shadow: 0 0 0 0 rgba(217, 119, 6, 0.85); outline: 2px solid #d97706; }
            45%  { box-shadow: 0 0 0 8px rgba(245, 158, 11, 0.35); outline: 2px solid #f59e0b; }
            100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0); outline: 2px solid transparent; }
        }
        .aj-bookmark-flash {
            animation: ajBookmarkFlash 2.2s ease-out;
            border-radius: 4px;
        }
    `;
    document.head.appendChild(style);
}

// ============================================================================
// 2. FIRESTORE BOOKMARK STORAGE HELPERS
// ============================================================================

/**
 * Reads the DM's bookmarks array from the currently active campaign.
 */
export function getCampaignBookmarks(campaign = window.appData?.activeCampaign) {
    const list = campaign?.dmBookmarks;
    return Array.isArray(list) ? list : [];
}

/**
 * Persists updated DM bookmarks to the active campaign document in Firestore
 * without forcing a destructive form re-render.
 */
async function persistCampaignBookmarks(nextBookmarks) {
    updateDerivedState();
    const camp = window.appData?.activeCampaign;
    if (!camp || !camp._isDM) return;

    const updatedCamp = { ...camp, dmBookmarks: nextBookmarks };

    // Optimistic local state update so subsequent reads see the latest bookmarks immediately
    window.appData.activeCampaign = updatedCamp;
    if (Array.isArray(window.appData.campaigns)) {
        window.appData.campaigns = window.appData.campaigns.map((c) =>
            c.id === updatedCamp.id ? updatedCamp : c
        );
    }

    // Refresh badges and inline field indicators without wiping unsaved form fields
    updateBookmarkBadgesUI(window.appData);
    enhanceBookmarkFieldIndicators(document.getElementById('app-container'), window.appData);

    await saveCampaign(updatedCamp);
}

// ============================================================================
// 3. INITIALIZATION & GLOBAL LISTENERS
// ============================================================================

/**
 * Attaches global focus, click, scroll, resize, and keyboard shortcut listeners
 * (Alt+B or Ctrl/Cmd+Shift+B) once so the DM can bookmark any text field.
 */
export function initBookmarkSystem() {
    if (bookmarksInitialized || typeof document === 'undefined') return;
    bookmarksInitialized = true;
    injectBookmarkStyles();

    document.addEventListener('focusin', (e) => {
        if (!isDmActive()) {
            hideFloatingBookmarkTrigger();
            return;
        }
        const field = getBookmarkableField(e.target);
        if (!field) return;
        activeFocusedField = field;
        lastTrackedField = field;
        positionFloatingBookmarkTrigger(field);
    });

    document.addEventListener('click', (e) => {
        if (
            e.target.closest('#aj-bookmark-trigger-pill') ||
            e.target.closest('#dm-bookmark-modal')
        ) {
            return;
        }
        if (!isDmActive()) {
            hideFloatingBookmarkTrigger();
            return;
        }
        const field = getBookmarkableField(e.target);
        if (field) {
            activeFocusedField = field;
            lastTrackedField = field;
            positionFloatingBookmarkTrigger(field);
        } else {
            hideFloatingBookmarkTrigger();
        }
    });

    const repositionHandler = () => {
        if (isDmActive() && activeFocusedField && document.body.contains(activeFocusedField)) {
            positionFloatingBookmarkTrigger(activeFocusedField);
        } else {
            hideFloatingBookmarkTrigger();
        }
    };

    window.addEventListener('scroll', repositionHandler, { passive: true, capture: true });
    window.addEventListener('resize', repositionHandler);

    // Keyboard shortcut: Alt+B or Ctrl+Shift+B / Cmd+Shift+B
    document.addEventListener('keydown', (e) => {
        if (!isDmActive()) return;
        const isShortcut =
            (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'b') ||
            ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'b');

        if (!isShortcut) return;

        const target = getBookmarkableField(document.activeElement) || lastTrackedField;
        if (target && document.body.contains(target)) {
            e.preventDefault();
            hideFloatingBookmarkTrigger();
            openCreateBookmarkModal(target);
        } else {
            // If no text field is active, Alt+B conveniently opens the Bookmarks & To-Do Manager
            e.preventDefault();
            openBookmarksTodoModal();
        }
    });
}

/**
 * Determines whether an element is a valid bookmarkable text input or textarea.
 */
function getBookmarkableField(el) {
    if (!el || !(el instanceof HTMLElement)) return null;
    if (!isDmActive()) return null;

    // Never bookmark inputs inside the bookmark modal itself or auth/settings modals
    if (
        el.closest('#dm-bookmark-modal') ||
        el.closest('#auth-screen') ||
        el.closest('#account-settings-modal') ||
        el.closest('#visibility-modal')
    ) {
        return null;
    }

    // Must live inside the main app, universal editor, popup container, or checklist modal
    const inValidContainer =
        el.closest('#app-container') ||
        el.closest('#universal-editor-modal') ||
        el.closest('#global-popup-container') ||
        el.closest('#checklist-modal');

    if (!inValidContainer) return null;

    // Skip search boxes that aren't editable content
    if (el.id === 'codex-search') return null;

    if (el.tagName === 'TEXTAREA' && !el.readOnly && !el.disabled) return el;
    if (
        el.tagName === 'INPUT' &&
        !el.readOnly &&
        !el.disabled &&
        ['text', 'url', 'number'].includes((el.type || 'text').toLowerCase())
    ) {
        return el;
    }
    return null;
}

// ============================================================================
// 4. EXACT FIELD LOCATOR CAPTURE & RESTORATION
// ============================================================================

const VIEW_LABELS = {
    campaign: 'Story Arcs',
    adventure: 'Adventure Arc',
    'adv-roster': 'Arc Roster',
    'session-edit': 'Session Editor',
    'pc-manager': 'Party Manifest',
    'pc-edit': 'Hero Journal',
    codex: 'Codex',
    bazaar: 'Bazaar',
    databases: 'Databases',
    storefront: 'Storefront',
    'shop-backroom': 'DM Backroom',
    rules: 'Rules Glossary',
    tables: 'Roll Tables',
    webs: 'Relationship Webs',
    atlas: 'World Atlas',
    calendar: 'Chronicle Timeline',
    journal: 'Campaign Tome',
    'activity-log': 'Activity Log',
    'pattern-nexus': 'Pattern Nexus'
};

const DM_MAIN_TAB_LABELS = {
    session: 'The Narrative',
    pcs: 'Hero Management',
    treasury: 'Treasury',
    preview: 'Live Scroll Preview'
};

const DM_SUB_TAB_LABELS = {
    setup: 'Setup & Scenes',
    clues: 'Clues & Loot',
    notes: 'DM Notes',
    chronicle: 'Chronicle'
};

const PC_TAB_LABELS = {
    identity: 'Identity & Stats',
    lore: 'Lore & Persona',
    inventory: 'Inventory & Logs',
    dm: 'DM Overview'
};

function getActivePcEditTab() {
    const tabs = ['identity', 'lore', 'inventory', 'dm'];
    for (const t of tabs) {
        const panel = document.getElementById(`pc-tab-content-${t}`);
        if (panel && !panel.classList.contains('hidden')) {
            return t;
        }
    }
    return 'identity';
}

/**
 * Inspects the active text field (or Universal Zen Editor) and captures all
 * context needed to navigate directly back to this exact spot later.
 */
function captureFieldLocator(fieldEl) {
    updateDerivedState();
    const state = window.appData || {};
    const camp = state.activeCampaign;
    const adv = state.activeAdventure;
    const session = state.activeSession;

    const view = state.currentView || 'campaign';
    const activeAdventureId = state.activeAdventureId || null;
    const activeSessionId = state.activeSessionId || null;
    const activePcId = state.activePcId || null;
    const activeWebId = state.activeWebId || null;
    const activeDmMainTab = state.activeDmMainTab || 'session';
    const activeDmSessionTab = state.activeDmSessionTab || 'setup';
    const pcEditTab = view === 'pc-edit' ? getActivePcEditTab() : null;

    // Detect special modal contexts
    const isUniversalEditor = fieldEl.id === 'ue-textarea';
    const targetInputId = isUniversalEditor
        ? (document.getElementById('ue-target-id')?.value || '')
        : '';

    let modalType = '';
    let codexId = '';
    let codexName = '';
    let checklistTab = '';
    let questCategory = '';
    let editingQuestId = null;
    let calendarDate = null;

    if (fieldEl.closest('#cx-edit-mode')) {
        modalType = 'codex';
        codexId = document.getElementById('cx-modal-id')?.value || '';
        codexName = document.getElementById('cx-modal-name')?.value?.trim() || 'Codex Entry';
    } else if (fieldEl.closest('#checklist-modal')) {
        modalType = 'checklist';
        checklistTab = state.activeChecklistTab || 'tasks';
        questCategory = state.activeQuestCategory || 'current';
        editingQuestId = state.editingQuestId || null;
    } else if (fieldEl.closest('#global-popup-container') && fieldEl.id === 'cal-note-text') {
        modalType = 'calendar-day';
        calendarDate = state.activeCalendarDate ? { ...state.activeCalendarDate } : null;
    }

    // Detect dynamic Clue Row ID (since .clue-input lacks an HTML id)
    let clueId = '';
    const clueRow = fieldEl.closest('.clue-row');
    if (clueRow) {
        clueId = clueRow.querySelector('.clue-id-input')?.value || '';
    }

    // Capture data-* attributes on the input
    const dataAttrs = {};
    Array.from(fieldEl.attributes).forEach((attr) => {
        if (attr.name.startsWith('data-') && attr.name !== 'data-has-bookmark') {
            dataAttrs[attr.name] = attr.value;
        }
    });

    // Fallback index inside #app-container
    let fallbackIndex = -1;
    const appContainer = document.getElementById('app-container');
    if (appContainer && appContainer.contains(fieldEl)) {
        const allFields = Array.from(
            appContainer.querySelectorAll("textarea, input[type='text'], input[type='url'], input[type='number']")
        );
        fallbackIndex = allFields.indexOf(fieldEl);
    }

    // Determine human-readable field label
    let fieldLabel = '';
    if (isUniversalEditor) {
        fieldLabel = document.getElementById('ue-title-text')?.textContent?.trim() || 'Smart Field';
    } else if (clueRow) {
        fieldLabel = 'Investigation Clue';
    } else {
        const parentWrap = fieldEl.closest('div');
        const labelEl = parentWrap?.querySelector('label');
        if (labelEl && labelEl.textContent.trim()) {
            fieldLabel = labelEl.textContent.trim().replace(/\s+/g, ' ');
        } else if (fieldEl.getAttribute('placeholder')) {
            fieldLabel = fieldEl.getAttribute('placeholder').slice(0, 44);
        } else {
            fieldLabel = 'Text Field';
        }
    }

    // Build clear location breadcrumb
    const crumbs = [];
    if (modalType === 'codex') {
        crumbs.push('Codex');
        if (codexName) crumbs.push(codexName);
    } else if (modalType === 'checklist') {
        crumbs.push(checklistTab === 'quests' ? 'Quest Log' : 'Sheet Tasks');
    } else if (modalType === 'calendar-day') {
        crumbs.push('Calendar Note');
    } else if (view === 'session-edit') {
        if (adv?.name) crumbs.push(adv.name);
        const draftName = document.getElementById('draft-name')?.value?.trim();
        crumbs.push(draftName || session?.name || 'Session Draft');
        crumbs.push(DM_MAIN_TAB_LABELS[activeDmMainTab] || activeDmMainTab);
        if (activeDmMainTab === 'session') {
            crumbs.push(DM_SUB_TAB_LABELS[activeDmSessionTab] || activeDmSessionTab);
        }
    } else if (view === 'pc-edit') {
        const pc = camp?.playerCharacters?.find((p) => p.id === activePcId);
        const pcName = document.getElementById('pc-edit-name')?.value?.trim() || pc?.name || 'Hero';
        crumbs.push('Party');
        crumbs.push(pcName);
        if (pcEditTab) crumbs.push(PC_TAB_LABELS[pcEditTab] || pcEditTab);
    } else {
        crumbs.push(VIEW_LABELS[view] || view);
        if (adv?.name && ['adventure', 'adv-roster'].includes(view)) {
            crumbs.push(adv.name);
        }
    }

    const locationLabel = crumbs.filter(Boolean).join(' › ');

    const cursorStart =
        typeof fieldEl.selectionStart === 'number'
            ? fieldEl.selectionStart
            : (fieldEl.value || '').length;
    const cursorEnd =
        typeof fieldEl.selectionEnd === 'number' ? fieldEl.selectionEnd : cursorStart;

    const rawVal = String(fieldEl.value || '').trim();
    const snippet = rawVal
        ? rawVal.length > 90
            ? `${rawVal.slice(0, 90)}...`
            : rawVal
        : '';

    const defaultTitle = modalType === 'codex'
        ? `${codexName} — ${fieldLabel}`
        : `${fieldLabel}`;

    return {
        view,
        activeAdventureId,
        activeSessionId,
        activePcId,
        activeWebId,
        activeDmMainTab,
        activeDmSessionTab,
        pcEditTab,
        modalType,
        codexId,
        codexName,
        checklistTab,
        questCategory,
        editingQuestId,
        calendarDate,
        isUniversalEditor,
        targetInputId,
        fieldId: isUniversalEditor ? '' : (fieldEl.id || ''),
        clueId,
        dataAttrs,
        fallbackIndex,
        fieldLabel,
        locationLabel,
        snippet,
        cursorStart,
        cursorEnd,
        defaultTitle
    };
}

/**
 * Finds the target input/textarea element for a bookmark inside a given root.
 */
function findFieldByLocator(locator, root = document) {
    if (!locator || !root) return null;

    // 1. Dynamic clue row match
    if (locator.clueId) {
        const clueHidden = root.querySelector(`.clue-id-input[value="${safeCssEscape(locator.clueId)}"]`);
        const clueInput = clueHidden?.closest('.clue-row')?.querySelector('.clue-input');
        if (clueInput) return clueInput;
    }

    // 2. Direct HTML ID match
    if (locator.fieldId) {
        const byId = document.getElementById(locator.fieldId);
        if (byId) return byId;
    }

    // 3. Exact data-* attribute match
    const entries = Object.entries(locator.dataAttrs || {});
    if (entries.length > 0) {
        const selector = entries
            .map(([k, v]) => `[${k}="${safeCssEscape(v)}"]`)
            .join('');
        const exact = root.querySelector(`textarea${selector}, input${selector}`);
        if (exact) return exact;
    }

    // 4. Fallback positional index inside #app-container
    if (typeof locator.fallbackIndex === 'number' && locator.fallbackIndex >= 0) {
        const appContainer = document.getElementById('app-container');
        if (appContainer) {
            const allFields = Array.from(
                appContainer.querySelectorAll("textarea, input[type='text'], input[type='url'], input[type='number']")
            );
            if (allFields[locator.fallbackIndex]) {
                return allFields[locator.fallbackIndex];
            }
        }
    }

    return null;
}

/**
 * Scrolls to, focuses, restores cursor selection, and flashes a target field.
 */
function focusAndFlashField(targetEl, cursorStart, cursorEnd) {
    if (!targetEl) return;

    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    targetEl.focus({ preventScroll: true });

    if (typeof cursorStart === 'number' && typeof targetEl.setSelectionRange === 'function') {
        const maxLen = (targetEl.value || '').length;
        const start = Math.min(Math.max(0, cursorStart), maxLen);
        const end = Math.min(Math.max(start, cursorEnd ?? start), maxLen);
        try {
            targetEl.setSelectionRange(start, end);
        } catch (_e) {
            // Ignore selection errors on number inputs
        }
    }

    const highlightBox = targetEl.closest('.scene-row') || targetEl.parentElement || targetEl;
    highlightBox.classList.remove('aj-bookmark-flash');
    void highlightBox.offsetWidth;
    highlightBox.classList.add('aj-bookmark-flash');
    setTimeout(() => {
        highlightBox.classList.remove('aj-bookmark-flash');
    }, 2300);
}

/**
 * Jumps straight back to the saved bookmark's view, adventure, session, PC, tab,
 * modal or Zen Editor, field, and cursor position.
 */
export function navigateToBookmark(bookmark) {
    if (!bookmark || !isDmActive()) return;

    // Close the Bookmarks manager modal
    document.getElementById('dm-bookmark-modal')?.classList.add('hidden');
    hideFloatingBookmarkTrigger();

    const camp = window.appData.activeCampaign;

    // Validate linked entities if applicable
    if (bookmark.modalType === 'codex' && bookmark.codexId) {
        const exists =
            (camp.codex || []).some((c) => c.id === bookmark.codexId) ||
            (camp.playerCharacters || []).some((p) => p.id === bookmark.codexId);
        if (!exists) {
            notify('That Codex entry no longer exists in this campaign.', 'error');
            return;
        }
        if (window.appData.currentView !== 'codex') {
            window.appActions.setView('codex');
        }
        setTimeout(() => {
            if (window.appActions.viewCodex) {
                window.appActions.viewCodex(bookmark.codexId);
                setTimeout(() => {
                    const editBtn = document.getElementById('cx-edit-btn');
                    if (editBtn) editBtn.click();
                    setTimeout(() => {
                        const target = findFieldByLocator(bookmark, document.getElementById('global-popup-container'));
                        focusAndFlashField(target, bookmark.cursorStart, bookmark.cursorEnd);
                    }, 80);
                }, 80);
            }
        }, 80);
        return;
    }

    // Restore routing IDs onto appData
    if (bookmark.activeAdventureId !== undefined) {
        window.appData.activeAdventureId = bookmark.activeAdventureId;
    }
    if (bookmark.activeSessionId !== undefined) {
        window.appData.activeSessionId = bookmark.activeSessionId;
    }
    if (bookmark.activePcId !== undefined) {
        window.appData.activePcId = bookmark.activePcId;
    }
    if (bookmark.activeWebId !== undefined) {
        window.appData.activeWebId = bookmark.activeWebId;
    }
    if (bookmark.activeDmMainTab) {
        window.appData.activeDmMainTab = bookmark.activeDmMainTab;
    }
    if (bookmark.activeDmSessionTab) {
        window.appData.activeDmSessionTab = bookmark.activeDmSessionTab;
    }

    updateDerivedState();

    // Guard against deleted sessions or characters
    if (bookmark.view === 'session-edit' && bookmark.activeSessionId && !window.appData.activeSession) {
        notify('That session record could not be found.', 'error');
        return;
    }
    if (
        bookmark.view === 'pc-edit' &&
        bookmark.activePcId &&
        !(camp.playerCharacters || []).some((p) => p.id === bookmark.activePcId)
    ) {
        notify('That hero journal could not be found.', 'error');
        return;
    }

    // Close any currently open popup or universal editor before routing
    const popup = document.getElementById('global-popup-container');
    if (popup) popup.innerHTML = '';
    document.getElementById('universal-editor-modal')?.classList.add('hidden');

    // Navigate to the target view
    if (bookmark.view && window.appActions?.setView) {
        window.appActions.setView(bookmark.view);
    } else {
        reRender(true);
    }

    // Post-render restoration
    requestAnimationFrame(() => {
        setTimeout(() => {
            // Switch PC Edit tab if needed
            if (bookmark.view === 'pc-edit' && bookmark.pcEditTab && typeof window.switchPCEditTab === 'function') {
                window.switchPCEditTab(bookmark.pcEditTab);
            }

            // Re-sync session budget if jumping to treasury
            if (bookmark.view === 'session-edit' && bookmark.activeDmMainTab === 'treasury') {
                window.appActions?.updateSessionBudget?.();
            }

            // Handle Checklist / Quest Log Modal
            if (bookmark.modalType === 'checklist') {
                window.appData.activeChecklistTab = bookmark.checklistTab || 'tasks';
                window.appData.activeQuestCategory = bookmark.questCategory || 'current';
                window.appData.editingQuestId = bookmark.editingQuestId || null;
                window.appActions?.openChecklistMenu?.();
                setTimeout(() => {
                    const target = findFieldByLocator(bookmark, document.getElementById('checklist-modal'));
                    focusAndFlashField(target, bookmark.cursorStart, bookmark.cursorEnd);
                }, 80);
                return;
            }

            // Handle Calendar Day Modal
            if (bookmark.modalType === 'calendar-day' && bookmark.calendarDate) {
                const { year, monthIndex, day } = bookmark.calendarDate;
                window.appActions?.openCalendarDay?.(year, monthIndex, day);
                setTimeout(() => {
                    const target = findFieldByLocator(bookmark, document.getElementById('global-popup-container'));
                    focusAndFlashField(target, bookmark.cursorStart, bookmark.cursorEnd);
                }, 80);
                return;
            }

            // Handle Universal Zen Editor field
            if (bookmark.isUniversalEditor && bookmark.targetInputId) {
                const underlyingInput = document.getElementById(bookmark.targetInputId);
                const viewCard = document.getElementById(`view-${bookmark.targetInputId}`);

                if (viewCard) {
                    viewCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }

                if (underlyingInput && window.appActions?.openUniversalEditor) {
                    window.appActions.openUniversalEditor(bookmark.targetInputId, bookmark.fieldLabel || 'Edit Content');
                    setTimeout(() => {
                        const ueArea = document.getElementById('ue-textarea');
                        focusAndFlashField(ueArea, bookmark.cursorStart, bookmark.cursorEnd);
                    }, 60);
                } else {
                    notify('Navigated to the page, but the specific text block was not found.', 'info');
                }
                return;
            }

            // Standard field inside #app-container
            const targetField = findFieldByLocator(bookmark, document.getElementById('app-container'));
            if (targetField) {
                focusAndFlashField(targetField, bookmark.cursorStart, bookmark.cursorEnd);
            } else {
                notify(`Jumped to ${bookmark.locationLabel || 'location'}.`, 'info');
            }
        }, 90);
    });
}

// ============================================================================
// 5. FLOATING "BOOKMARK" PILL, HEADER/SHEET BADGES & FIELD INDICATORS
// ============================================================================

function hideFloatingBookmarkTrigger() {
    document.getElementById('aj-bookmark-trigger-pill')?.remove();
}

function positionFloatingBookmarkTrigger(fieldEl) {
    hideFloatingBookmarkTrigger();
    if (!isDmActive() || !fieldEl || !document.body.contains(fieldEl)) return;

    // Inside the Universal Zen Editor, the toolbar already has a dedicated Bookmark button
    if (fieldEl.id === 'ue-textarea') return;

    const rect = fieldEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    // Hide pill if the field is scrolled out of the visible viewport
    if (rect.bottom < 64 || rect.top > window.innerHeight - 60) return;

    const pill = document.createElement('button');
    pill.id = 'aj-bookmark-trigger-pill';
    pill.type = 'button';
    pill.className = 'aj-bookmark-float-pill';
    pill.title = 'Drop a DM Bookmark & To-Do Reminder here (Alt+B)';
    pill.innerHTML = `<i class="fa-solid fa-bookmark text-amber-400"></i><span>Bookmark</span>`;

    const top = Math.max(64, Math.min(window.innerHeight - 84, rect.top - 14));
    const left = Math.max(12, Math.min(window.innerWidth - 118, rect.right - 104));
    pill.style.top = `${Math.round(top)}px`;
    pill.style.left = `${Math.round(left)}px`;

    pill.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideFloatingBookmarkTrigger();
        openCreateBookmarkModal(fieldEl);
    });

    document.body.appendChild(pill);
}

/**
 * Updates visibility and open reminder badges on the DM header button,
 * the Action Sheet button, and the Universal Zen Editor toolbar button.
 */
export function updateBookmarkBadgesUI(state = window.appData) {
    const camp = state?.activeCampaign;
    const isDm = Boolean(camp && camp._isDM && state.currentView !== 'home');

    const headerBtn = document.getElementById('header-bookmarks-btn');
    const headerBadge = document.getElementById('header-badge-bookmarks');
    const sheetBtn = document.getElementById('dm-bookmarks-sheet-btn');
    const sheetBadge = document.getElementById('sheet-badge-bookmarks');
    const ueBtn = document.getElementById('ue-bookmark-btn');

    if (!isDm) {
        headerBtn?.classList.add('hidden');
        headerBadge?.classList.add('hidden');
        sheetBtn?.classList.add('hidden');
        sheetBadge?.classList.add('hidden');
        ueBtn?.classList.add('hidden');
        hideFloatingBookmarkTrigger();
        return;
    }

    const openCount = getCampaignBookmarks(camp).filter((b) => !b.completed).length;

    headerBtn?.classList.remove('hidden');
    sheetBtn?.classList.remove('hidden');
    ueBtn?.classList.remove('hidden');

    if (openCount > 0) {
        if (headerBadge) {
            headerBadge.textContent = openCount > 99 ? '99+' : String(openCount);
            headerBadge.classList.remove('hidden');
        }
        if (sheetBadge) {
            sheetBadge.textContent = openCount > 99 ? '99+' : String(openCount);
            sheetBadge.classList.remove('hidden');
        }
    } else {
        headerBadge?.classList.add('hidden');
        sheetBadge?.classList.add('hidden');
    }
}

/**
 * Places visual bookmark ribbons on any field or Smart Field card in the
 * current view that has an open DM bookmark.
 */
export function enhanceBookmarkFieldIndicators(root = document.getElementById('app-container'), state = window.appData) {
    if (!root || !isDmActive()) return;

    // Remove previous badges
    root.querySelectorAll('.aj-field-bookmark-badge').forEach((b) => b.remove());

    const openBookmarks = getCampaignBookmarks(state?.activeCampaign).filter((b) => !b.completed);
    if (openBookmarks.length === 0) return;

    const matching = openBookmarks.filter((bm) => {
        if (bm.modalType) return false; // Modal-scoped bookmarks live inside popups
        if (bm.view !== state.currentView) return false;
        if (bm.view === 'session-edit' && bm.activeSessionId && bm.activeSessionId !== state.activeSessionId) {
            return false;
        }
        if (bm.view === 'pc-edit' && bm.activePcId && bm.activePcId !== state.activePcId) {
            return false;
        }
        return true;
    });

    matching.forEach((bm) => {
        let anchorEl = null;

        if (bm.isUniversalEditor && bm.targetInputId) {
            const viewCard = document.getElementById(`view-${bm.targetInputId}`);
            anchorEl = viewCard?.closest('.scene-row') || viewCard?.parentElement || null;
        } else {
            const field = findFieldByLocator(bm, root);
            anchorEl = field?.closest('.clue-row') || field?.parentElement || null;
        }

        if (!anchorEl) return;
        if (anchorEl.querySelector(`:scope > .aj-field-bookmark-badge[data-bm-id="${safeCssEscape(bm.id)}"]`)) {
            return;
        }

        const badge = document.createElement('button');
        badge.type = 'button';
        badge.className = 'aj-field-bookmark-badge';
        badge.setAttribute('data-bm-id', bm.id);
        badge.title = `DM Bookmark (${bm.createdAt}): ${bm.title}`;
        badge.innerHTML = `<i class="fa-solid fa-bookmark text-amber-600 text-[9px] shrink-0"></i><span>${escapeHtml(bm.title)}</span>`;

        badge.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openBookmarksTodoModal();
        });

        anchorEl.insertBefore(badge, anchorEl.firstChild);
    });
}

// ============================================================================
// 6. DROP BOOKMARK POPUP MODAL (TITLE + AUTO DATE STAMP)
// ============================================================================

/**
 * Convenience entry point for toolbar buttons (e.g., inside the Universal Zen Editor).
 */
export function openCreateBookmarkForActiveField(explicitFieldId = null) {
    if (!isDmActive()) return;
    const el = explicitFieldId
        ? document.getElementById(explicitFieldId)
        : (getBookmarkableField(document.activeElement) || lastTrackedField);

    if (!el || !document.body.contains(el)) {
        notify('Click inside any text box first to drop a bookmark there.', 'info');
        return;
    }
    hideFloatingBookmarkTrigger();
    openCreateBookmarkModal(el);
}

/**
 * Opens the parchment-styled "Drop Field Bookmark" dialog for a specific input/textarea.
 */
export function openCreateBookmarkModal(fieldEl) {
    if (!fieldEl || !isDmActive()) return;

    const locator = captureFieldLocator(fieldEl);
    const now = new Date();
    const dateStamp = formatBookmarkDateStamp(now);

    let modal = document.getElementById('dm-bookmark-modal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'dm-bookmark-modal';
        modal.className =
            'fixed inset-0 z-[26000] bg-stone-950/85 backdrop-blur-sm flex items-center justify-center p-4';
        document.body.appendChild(modal);
    }

    modal.innerHTML = `
        <div class="bg-[#f4ebd8] rounded-sm border-2 border-stone-700 shadow-[0_15px_40px_rgba(0,0,0,0.85)] max-w-md w-full relative overflow-hidden flex flex-col animate-in">
            <div class="h-2 w-full bg-amber-600"></div>

            <div class="bg-stone-900 px-4 py-3 border-b-2 border-red-900 flex items-center justify-between gap-2">
                <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-8 h-8 rounded-sm bg-amber-600/20 border border-amber-500/40 flex items-center justify-center shrink-0">
                        <i class="fa-solid fa-bookmark text-amber-400 text-sm"></i>
                    </div>
                    <div class="min-w-0">
                        <h2 class="font-serif text-base font-bold text-amber-50 truncate">Drop Field Bookmark</h2>
                        <p class="text-[10px] text-stone-400 uppercase tracking-widest truncate">${escapeHtml(dateStamp)}</p>
                    </div>
                </div>
                <button type="button" id="close-create-bm-modal" class="text-stone-400 hover:text-white transition w-7 h-7 flex items-center justify-center">
                    <i class="fa-solid fa-xmark text-lg"></i>
                </button>
            </div>

            <div class="p-4 sm:p-5 space-y-4 bg-[#fdfbf7]">
                <div class="p-3 rounded-sm bg-amber-50/70 border border-[#d4c5a9] text-xs space-y-1 shadow-inner">
                    <div class="text-[9px] font-bold uppercase tracking-widest text-amber-800">
                        <i class="fa-solid fa-location-dot mr-1"></i> Pinned Spot
                    </div>
                    <div class="font-bold text-stone-900 font-serif">${escapeHtml(locator.locationLabel)}</div>
                    <div class="text-[11px] text-stone-600">Field: <strong class="text-stone-900">${escapeHtml(locator.fieldLabel)}</strong></div>
                    ${
                        locator.snippet
                            ? `<div class="text-[11px] text-stone-500 italic truncate">"${escapeHtml(locator.snippet)}"</div>`
                            : ''
                    }
                </div>

                <div>
                    <label for="new-bookmark-title-input" class="block text-[10px] font-bold uppercase tracking-widest text-stone-600 mb-1.5">
                        Bookmark / To-Do Reminder Title *
                    </label>
                    <input type="text" id="new-bookmark-title-input" value="${escapeHtml(locator.defaultTitle)}"
                        placeholder="e.g. Finish encounter loot, flesh out tavern rumors..."
                        class="w-full p-2.5 bg-white border border-[#d4c5a9] rounded-sm text-sm font-bold text-stone-900 focus:border-red-900 outline-none shadow-inner" />
                </div>
            </div>

            <div class="bg-[#e8dec7] px-4 py-3 border-t border-[#d4c5a9] flex items-center justify-end gap-2">
                <button type="button" id="cancel-create-bm-btn" class="px-4 py-2 text-stone-600 border border-stone-400 rounded-sm hover:bg-stone-300 transition font-bold uppercase tracking-wider text-[10px]">
                    Cancel
                </button>
                <button type="button" id="confirm-create-bm-btn" class="px-4 py-2 bg-stone-900 text-amber-50 rounded-sm hover:bg-stone-800 transition font-bold uppercase tracking-wider text-[10px] shadow-md flex items-center gap-1.5">
                    <i class="fa-solid fa-bookmark text-amber-400"></i>
                    <span>Save Bookmark</span>
                </button>
            </div>
        </div>
    `;

    modal.classList.remove('hidden');

    const titleInput = modal.querySelector('#new-bookmark-title-input');
    if (titleInput) {
        titleInput.focus();
        titleInput.select();
    }

    const closeModal = () => modal.classList.add('hidden');
    modal.querySelector('#close-create-bm-modal')?.addEventListener('click', closeModal);
    modal.querySelector('#cancel-create-bm-btn')?.addEventListener('click', closeModal);
    modal.onclick = (e) => {
        if (e.target === modal) closeModal();
    };

    const saveBookmarkHandler = async () => {
        const saveBtn = modal.querySelector('#confirm-create-bm-btn');
        const titleVal = titleInput?.value.trim() || locator.defaultTitle || 'Untitled Bookmark';

        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Saving...</span>`;
        }

        const newEntry = {
            id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            title: titleVal,
            createdAt: dateStamp,
            createdIso: now.toISOString(),
            completed: false,
            ...locator
        };

        try {
            const existing = getCampaignBookmarks();
            await persistCampaignBookmarks([newEntry, ...existing]);
            closeModal();
            notify(`Bookmark saved: "${titleVal}"`, 'success');
        } catch (err) {
            console.error('Failed to save DM bookmark:', err);
            notify('Failed to save bookmark. Please try again.', 'error');
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = `<i class="fa-solid fa-bookmark text-amber-400"></i> <span>Save Bookmark</span>`;
            }
        }
    };

    modal.querySelector('#confirm-create-bm-btn')?.addEventListener('click', saveBookmarkHandler);
    titleInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveBookmarkHandler();
        } else if (e.key === 'Escape') {
            closeModal();
        }
    });
}

// ============================================================================
// 7. FULL DM BOOKMARKS & TO-DO MANAGER MODAL
// ============================================================================

/**
 * Opens the full DM Bookmarks & To-Do List manager modal with Open/Completed/All
 * filtering, inline title editing, completion toggles, and instant Jump-To buttons.
 */
export function openBookmarksTodoModal() {
    if (!isDmActive()) return;

    let modal = document.getElementById('dm-bookmark-modal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'dm-bookmark-modal';
        modal.className =
            'fixed inset-0 z-[26000] bg-stone-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4';
        document.body.appendChild(modal);
    }

    const renderManager = () => {
        const all = getCampaignBookmarks();
        const openCount = all.filter((b) => !b.completed).length;
        const doneCount = all.filter((b) => b.completed).length;

        const filtered = all.filter((b) => {
            if (activeTodoFilter === 'open') return !b.completed;
            if (activeTodoFilter === 'completed') return Boolean(b.completed);
            return true;
        });

        modal.innerHTML = `
            <div class="bg-[#f4ebd8] rounded-sm border-2 border-stone-700 shadow-[0_15px_40px_rgba(0,0,0,0.85)] max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden animate-in">
                <div class="h-2 w-full bg-amber-600 shrink-0"></div>

                <!-- Header -->
                <div class="bg-stone-900 p-4 border-b-4 border-red-900 flex items-center justify-between gap-3 shrink-0">
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="w-9 h-9 rounded-sm bg-amber-600/20 border border-amber-500/40 flex items-center justify-center shrink-0">
                            <i class="fa-solid fa-bookmark text-amber-400 text-base"></i>
                        </div>
                        <div class="min-w-0">
                            <h2 class="font-serif text-lg sm:text-xl font-bold text-amber-50 truncate">
                                DM Bookmarks &amp; To-Do
                            </h2>
                            <p class="text-[10px] sm:text-xs text-stone-400 truncate">
                                Click <strong>Go</strong> to jump straight back to that exact field and cursor spot.
                            </p>
                        </div>
                    </div>
                    <button type="button" id="close-bm-manager-btn" class="text-stone-400 hover:text-white transition w-8 h-8 flex items-center justify-center shrink-0">
                        <i class="fa-solid fa-xmark text-xl"></i>
                    </button>
                </div>

                <!-- Filter Bar -->
                <div class="px-4 py-3 bg-[#e8dec7] border-b border-[#d4c5a9] flex items-center justify-between gap-2 flex-wrap shrink-0">
                    <div class="flex items-center gap-1.5">
                        <button type="button" data-bm-filter="open"
                            class="bm-filter-btn px-3 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wider border transition ${
                                activeTodoFilter === 'open'
                                    ? 'bg-stone-900 border-stone-900 text-amber-400 shadow-sm'
                                    : 'bg-white border-[#d4c5a9] text-stone-600 hover:text-stone-900'
                            }">
                            Open (${openCount})
                        </button>
                        <button type="button" data-bm-filter="completed"
                            class="bm-filter-btn px-3 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wider border transition ${
                                activeTodoFilter === 'completed'
                                    ? 'bg-emerald-800 border-emerald-900 text-white shadow-sm'
                                    : 'bg-white border-[#d4c5a9] text-stone-600 hover:text-stone-900'
                            }">
                            Completed (${doneCount})
                        </button>
                        <button type="button" data-bm-filter="all"
                            class="bm-filter-btn px-3 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wider border transition ${
                                activeTodoFilter === 'all'
                                    ? 'bg-stone-700 border-stone-800 text-white shadow-sm'
                                    : 'bg-white border-[#d4c5a9] text-stone-600 hover:text-stone-900'
                            }">
                            All (${all.length})
                        </button>
                    </div>

                    ${
                        doneCount > 0
                            ? `<button type="button" id="clear-completed-bm-btn"
                                class="text-[10px] font-bold uppercase tracking-wider text-red-800 hover:text-red-600 hover:underline px-2 py-1">
                                <i class="fa-solid fa-broom mr-1"></i> Clear Completed (${doneCount})
                            </button>`
                            : ''
                    }
                </div>

                <!-- Scrollable List -->
                <div class="overflow-y-auto custom-scrollbar flex-1 min-h-[220px] p-4 space-y-2.5 bg-[#fdfbf7]">
                    ${
                        filtered.length === 0
                            ? `<div class="text-center py-12 text-xs text-stone-500 space-y-2">
                                <i class="fa-regular fa-bookmark text-3xl text-stone-400"></i>
                                <p class="font-serif text-sm text-stone-700">No bookmarks in this view.</p>
                                <p class="text-[11px] text-stone-500 max-w-sm mx-auto leading-relaxed">
                                    Click into any text box across your campaign and tap <strong class="text-amber-800">Bookmark</strong>
                                    (or press <kbd class="px-1.5 py-0.5 bg-stone-200 border border-stone-300 rounded text-[10px] font-mono">Alt+B</kbd>) to pin a reminder here.
                                </p>
                            </div>`
                            : filtered
                                  .map(
                                      (bm) => `
                                    <div class="p-3 rounded-sm bg-white border ${
                                        bm.completed ? 'border-stone-200 opacity-70' : 'border-[#d4c5a9] hover:border-amber-500'
                                    } shadow-sm flex items-start justify-between gap-3 transition">
                                        <div class="flex items-start gap-2.5 min-w-0 flex-1">
                                            <input type="checkbox" data-modal-toggle-bm="${escapeHtml(bm.id)}"
                                                ${bm.completed ? 'checked' : ''}
                                                title="Toggle complete"
                                                class="modal-bm-check mt-1.5 w-4 h-4 rounded-sm border-stone-400 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0" />
                                            <div class="min-w-0 flex-1 space-y-1">
                                                <input type="text" data-rename-bm-id="${escapeHtml(bm.id)}"
                                                    value="${escapeHtml(bm.title)}"
                                                    class="modal-bm-title-input w-full px-2 py-1 bg-[#fdfbf7] border border-transparent hover:border-[#d4c5a9] focus:border-amber-600 focus:bg-white rounded-sm text-xs sm:text-sm font-bold outline-none ${
                                                        bm.completed ? 'line-through text-stone-400' : 'text-stone-900'
                                                    }" />
                                                <div class="flex items-center gap-2 flex-wrap text-[10px] text-amber-800 font-bold uppercase tracking-wider">
                                                    <span><i class="fa-regular fa-clock mr-1 text-stone-400"></i>${escapeHtml(bm.createdAt)}</span>
                                                    <span class="text-stone-300">•</span>
                                                    <span class="text-stone-600">${escapeHtml(bm.locationLabel || 'Campaign')}</span>
                                                </div>
                                                <div class="text-[11px] text-stone-500 font-serif">
                                                    Field: <strong class="text-stone-700 font-sans">${escapeHtml(bm.fieldLabel || 'Text Field')}</strong>
                                                    ${bm.snippet ? ` — <em>"${escapeHtml(bm.snippet)}"</em>` : ''}
                                                </div>
                                            </div>
                                        </div>

                                        <div class="flex items-center gap-1.5 shrink-0 pt-0.5">
                                            <button type="button" data-modal-jump-bm="${escapeHtml(bm.id)}"
                                                class="modal-bm-jump-btn px-3 py-1.5 bg-stone-900 hover:bg-red-900 text-amber-50 text-[10px] font-bold uppercase tracking-wider rounded-sm shadow-sm flex items-center gap-1.5 transition">
                                                <span>Go</span>
                                                <i class="fa-solid fa-arrow-right text-[9px]"></i>
                                            </button>
                                            <button type="button" data-modal-del-bm="${escapeHtml(bm.id)}"
                                                title="Delete bookmark"
                                                class="modal-bm-del-btn w-7 h-7 flex items-center justify-center text-stone-400 hover:text-red-700 hover:bg-red-50 rounded-sm transition">
                                                <i class="fa-solid fa-trash text-xs"></i>
                                            </button>
                                        </div>
                                    </div>
                                `
                                  )
                                  .join('')
                    }
                </div>

                <!-- Footer Tip -->
                <div class="px-4 py-2.5 bg-[#e8dec7] border-t border-[#d4c5a9] text-[10px] text-stone-600 flex items-center justify-between gap-2 shrink-0">
                    <span><i class="fa-solid fa-shield-halved text-red-900 mr-1"></i> Private to Dungeon Master</span>
                    <span class="hidden sm:inline text-stone-500">Shortcut: <strong>Alt+B</strong> or <strong>Ctrl+Shift+B</strong></span>
                </div>
            </div>
        `;

        modal.classList.remove('hidden');

        modal.onclick = (e) => {
            if (e.target === modal) modal.classList.add('hidden');
        };

        modal.querySelector('#close-bm-manager-btn')?.addEventListener('click', () => {
            modal.classList.add('hidden');
        });

        modal.querySelectorAll('.bm-filter-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeTodoFilter = btn.getAttribute('data-bm-filter') || 'open';
                renderManager();
            });
        });

        modal.querySelector('#clear-completed-bm-btn')?.addEventListener('click', async () => {
            try {
                const remaining = getCampaignBookmarks().filter((b) => !b.completed);
                await persistCampaignBookmarks(remaining);
                notify('Completed bookmarks cleared.', 'info');
                renderManager();
            } catch (err) {
                console.error('Failed to clear completed bookmarks:', err);
                notify('Could not clear completed bookmarks.', 'error');
            }
        });

        modal.querySelectorAll('.modal-bm-check').forEach((cb) => {
            cb.addEventListener('change', async () => {
                try {
                    const id = cb.getAttribute('data-modal-toggle-bm');
                    const updated = getCampaignBookmarks().map((b) =>
                        b.id === id ? { ...b, completed: cb.checked } : b
                    );
                    await persistCampaignBookmarks(updated);
                    renderManager();
                } catch (err) {
                    console.error('Failed to toggle bookmark:', err);
                }
            });
        });

        modal.querySelectorAll('.modal-bm-title-input').forEach((inp) => {
            inp.addEventListener('change', async () => {
                const id = inp.getAttribute('data-rename-bm-id');
                const nextTitle = inp.value.trim();
                if (!nextTitle) return;
                try {
                    const updated = getCampaignBookmarks().map((b) =>
                        b.id === id ? { ...b, title: nextTitle } : b
                    );
                    await persistCampaignBookmarks(updated);
                } catch (err) {
                    console.error('Failed to rename bookmark:', err);
                }
            });
        });

        modal.querySelectorAll('.modal-bm-jump-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-modal-jump-bm');
                const bm = getCampaignBookmarks().find((b) => b.id === id);
                if (bm) navigateToBookmark(bm);
            });
        });

        modal.querySelectorAll('.modal-bm-del-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                try {
                    const id = btn.getAttribute('data-modal-del-bm');
                    const remaining = getCampaignBookmarks().filter((b) => b.id !== id);
                    await persistCampaignBookmarks(remaining);
                    notify('Bookmark removed.', 'info');
                    renderManager();
                } catch (err) {
                    console.error('Failed to delete bookmark:', err);
                }
            });
        });
    };

    renderManager();
}
