// actions.js — button and form handlers without inline JavaScript
//
// Load this first, in <head>. Write handlers as data attributes:
//
//     <button data-onclick="saveBio()">            click, change, input, submit...
//     <input data-onenter="addComment(5)">         runs when Enter is pressed
//
// The text is NOT run as JavaScript. It is read by the small parser below, which
// only accepts calls to the functions in ALLOWED and HELPERS, plain values, and
// this.style changes. That lets the Content-Security-Policy block inline scripts,
// so text typed by a user can never run as code.
//
// Adding a new handler? Put the function name in ALLOWED.
// Putting text or an id inside a handler? Use ${jsArg(value)}, without quotes.
(function () {
    'use strict';

    const EVENTS = ['click', 'change', 'input', 'submit', 'keydown', 'error', 'focus', 'blur', 'mouseover', 'mouseout'];

    // Functions in the page scripts that a handler may call.
    const ALLOWED = new Set([
        '_bppdDelCmt', '_bppdEditCmt', '_bppdEditReply', '_bppdLikeCmt', '_bppdPostComment', '_bppdPostReply',
        '_bppdToggleLike', '_bppdToggleReply', '_bpSwitchTab', '_bpToggleFollow', '_legacyCloseBreederProfile',
        '_pdNext', '_pdPrev', '_pdToggleLike', '_pdToggleSave', '_setMyReviewFilter', '_swipePetThumbClick',
        'addNewTag', 'addPost', 'addPostDetailComment', 'addSavedCommentReply', 'applyFilters', 'autoResize',
        'backToList', 'cancelDeletionFromLogin', 'cancelEditReview', 'checkPasswordStrength', 'clearSearch',
        'closeBreederProfile', 'closeCheckEmail', 'closeDeleteModal', 'closeDocumentModal', 'closeFollowPanel',
        'closeForgotPanel', 'closeLightbox', 'closeMatch', 'closeMessagesModal', 'closeMobileDrawer', 'closeModal',
        'closeMyReviewsPanel', 'closeNewChat', 'closePetDetails', 'closePostDetail', 'closeSavedPostsPanel',
        'closeSettingsPanel', 'confirmDeleteConversation', 'createAccount', 'debounceCheckEmail',
        'debounceCheckUsername', 'deleteAnimal', 'deleteConversation', 'deleteCurrentPost', 'deleteDetailComment',
        'deleteSavedComment', 'deleteSavedReply', 'doResetPassword', 'editAnimal', 'editBio', 'editCurrentPost',
        'editDetailComment', 'editName', 'filterConversations', 'fpGoBack', 'goToStep', 'goToStep2', 'goToStep3',
        'handleImageUpload', 'handleInputKeydown', 'handleLogin', 'handleLogout', 'handleTyping', 'insertEmoji',
        'messageBreederFromProfile', 'messageMatch', 'messageOwner', 'onPwInput', 'onTypeFilterChange',
        'openAddAnimalModal', 'openBPPostDetail', 'openBreederProfile', 'openContactModal', 'openConversation',
        'openCoverModal', 'openCropModal', 'openFollowPanel', 'openForgotPanel', 'openHealthDoc', 'openMessenger',
        'openPetDetailsDrawer', 'openPostDetail', 'openPostMenu', 'openProfileModal', 'openRateModal',
        'openSavedPostDetail', 'openSavedPostsPanel', 'openSettingsPanel', 'postDetailReply',
        'previewAnimalDocuments', 'previewEditDocs', 'proceedWithDeletion', 'rateMatchBreeder', 'removeAnimalDoc',
        'removeTag', 'renderBreedersTab', 'resendCode', 'resendConfirmation', 'resendForgotOtp', 'resetFilters',
        'saveAnimal', 'saveAnimalDetails', 'saveBio', 'saveCommentEdit', 'saveContact', 'saveCover',
        'saveEditReview', 'saveForgotPassword', 'saveName', 'savePostEdit', 'saveProfile', 'saveTag',
        'scrollToAnimals', 'searchNewChatContacts', 'selectType', 'sendForgotOtp', 'sendMessage', 'setEditStar',
        'setFilter', 'settingsCancelDeletion', 'settingsDeleteAccount', 'settingsResendEmailOtp',
        'settingsResendPwOtp', 'settingsResendUnameOtp', 'settingsResetEmailStep', 'settingsResetPwStep',
        'settingsResetUnameStep', 'settingsSavePassword', 'settingsSendEmailOtp', 'settingsSendPwOtp',
        'settingsSendUnameOtp', 'settingsShowDeleteConfirm', 'settingsVerifyEmailOtp', 'settingsVerifyPwOtp',
        'settingsVerifyUnameOtp', 'shareAnimal', 'sharePost', 'showCommentEditHistory', 'showDocuments',
        'showPassed', 'showReviews', 'startChat', 'swipe', 'switchFollowTab', 'toggleChatInfo',
        'toggleDetailCommentLike', 'toggleDetailCommentReply', 'toggleEditReview', 'toggleEmojiPicker',
        'toggleFilters', 'toggleFpPw', 'toggleLike', 'toggleMobileMenu', 'togglePassword', 'toggleProfileDropdown',
        'togglePw', 'toggleSave', 'toggleSavedCommentLike', 'toggleSavedCommentReply', 'toggleSavedPostLike',
        'unsavePost', 'updateAnimalTypeOptions', 'updateBreeds', 'updateEditAnimalTypeOptions', 'verifyCode',
        'verifyForgotOtp', 'viewAnimal', 'viewProfile',
    ]);

    const byId = id => document.getElementById(id);

    // Small jobs that used to be written inline.
    const HELPERS = {
        clickOn(id) { const el = byId(id); if (el) el.click(); },
        clickFirst(selector) { const el = document.querySelector(selector); if (el) el.click(); },
        focusOn(id) { const el = byId(id); if (el) el.focus(); },
        removeById(id) { const el = byId(id); if (el) el.remove(); },
        removeNearest(el, selector) { const box = el.closest(selector); if (box) box.remove(); },
        unlockScroll() { document.body.style.overflow = ''; },
        go(path) { if (/^(\.\.\/)?[\w-]+\.html$/.test(path)) window.location.href = path; },
        rememberEdit() { sessionStorage.setItem('enableEdit', 'true'); },
        customizeProfile(event) {
            event.preventDefault();
            event.stopPropagation();
            const menu = byId('profileDropdown');
            if (menu) menu.classList.remove('active');
            if (typeof window.enableEditMode === 'function') window.enableEditMode();
        },
        requestVerification(type, id, button) { window.VerifyUI.request(type, id, button); },
        openCurrentPetPhoto() { window._openSwipePetLightbox(window._swipePetImgIdx || 0); },
        zoomImage(img) { if (img.src) window.openLightbox(img.src); },

        // Typing
        countInto(input, id) { const el = byId(id); if (el) el.textContent = input.value.length; },
        digitsOnly(input) { input.value = input.value.replace(/[^0-9]/g, '').slice(0, 6); },
        usernameOnly(input, max) { input.value = input.value.toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, max || undefined); },
        matchEnables(input, word, id) { const el = byId(id); if (el) el.disabled = input.value !== word; },

        // Pictures that fail to load. If the replacement fails too, stop there.
        useImage(img, src) { if (img.getAttribute('src') !== src) img.src = src; },
        useAvatar(img, nameId) {
            const name = (nameId && (byId(nameId) || {}).textContent) || img.alt || 'User';
            HELPERS.useImage(img, typeof window.defaultAvatar === 'function' ? window.defaultAvatar(name) : '');
        },
        hideParent(img) { img.parentElement.style.display = 'none'; },
        showNext(img) { img.style.display = 'none'; img.nextElementSibling.style.display = 'flex'; },
        swapFor(img, id) { img.style.display = 'none'; const el = byId(id); if (el) el.style.display = 'block'; },
        initialText(img, letter) { img.parentNode.textContent = letter; },
        initialFallback(img, letter) {
            const span = document.createElement('span');
            span.style.cssText = 'font-size:18px;font-weight:700;color:#6b7280;display:flex;align-items:center;justify-content:center;height:100%;';
            span.textContent = letter;
            img.parentNode.replaceChildren(span);
        },
        initialsBadge(img, className) {
            img.style.display = 'none';
            const div = document.createElement('div');
            div.className = className;
            div.textContent = img.dataset.initials;
            img.parentNode.insertBefore(div, img);
        },
    };

    // ── Parser ───────────────────────────────────────────────────────────
    const TOKEN = /\s*(?:('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)|([()\[\],;=]))/y;

    function tokenize(text) {
        const out = [];
        TOKEN.lastIndex = 0;
        while (TOKEN.lastIndex < text.length) {
            if (!text.slice(TOKEN.lastIndex).trim()) break;
            const m = TOKEN.exec(text);
            if (!m) throw new Error('not allowed here: ' + text);
            if (m[1] !== undefined) out.push({ type: 'value', value: readString(m[1]) });
            else if (m[2] !== undefined) out.push({ type: 'value', value: Number(m[2]) });
            else if (m[3] !== undefined) out.push({ type: 'name', name: m[3] });
            else out.push({ type: m[4] });
        }
        return out;
    }

    function readString(raw) {
        if (raw[0] === '"') return JSON.parse(raw);
        return raw.slice(1, -1).replace(/\\(.)/g, '$1');
    }

    const CONSTANTS = { true: true, false: false, null: null, undefined: undefined, NaN: NaN };
    const LIVE = {                                       // values read when the event happens
        'this': (el) => el,
        'event': (el, event) => event,
        'this.value': (el) => el.value,
    };

    function parse(text) {
        const tokens = tokenize(text);
        let i = 0;
        const next = type => {
            const t = tokens[i++];
            if (!t || (type && t.type !== type)) throw new Error('unexpected text in: ' + text);
            return t;
        };
        const at = type => tokens[i] && tokens[i].type === type;

        function argument() {
            if (at('[')) {
                next('[');
                const items = [];
                while (!at(']')) { items.push(argument()); if (!at(']')) next(','); }
                next(']');
                return (el, event) => items.map(get => get(el, event));
            }
            const t = next();
            if (t.type === 'value') return () => t.value;
            if (t.type === 'name' && Object.hasOwn(LIVE, t.name)) return LIVE[t.name];
            if (t.type === 'name' && Object.hasOwn(CONSTANTS, t.name)) return () => CONSTANTS[t.name];
            throw new Error('unexpected value in: ' + text);
        }

        const steps = [];
        while (i < tokens.length) {
            if (at(';')) { next(';'); continue; }
            const name = next('name').name;

            if (name === 'return') {
                if (next('name').name !== 'false') throw new Error('only "return false" is allowed');
                steps.push({ stop: true });
            } else if (at('=')) {
                const style = /^this\.style\.([A-Za-z]+)$/.exec(name);
                if (!style) throw new Error('only this.style can be changed: ' + text);
                next('=');
                const value = next('value').value;
                steps.push({ run: el => { el.style[style[1]] = value; } });
            } else {
                next('(');
                const args = [];
                while (!at(')')) { args.push(argument()); if (!at(')')) next(','); }
                next(')');
                steps.push({ run: call(name, args) });
            }
            if (i < tokens.length) next(';');
        }
        return steps;
    }

    function call(name, args) {
        if (name === 'event.preventDefault') return (el, event) => event.preventDefault();
        if (name === 'event.stopPropagation') return (el, event) => event.stopPropagation();
        const helper = Object.hasOwn(HELPERS, name) ? HELPERS[name] : null;
        if (!helper && !ALLOWED.has(name)) throw new Error('function not in the allowed list: ' + name);
        return (el, event) => {
            const fn = helper || window[name];
            if (typeof fn !== 'function') { console.warn('[actions] not loaded on this page: ' + name); return; }
            fn.apply(null, args.map(get => get(el, event)));
        };
    }

    const cache = new Map();
    function handler(text) {
        if (!cache.has(text)) {
            let steps = [];
            try { steps = parse(text); } catch (e) { console.error('[actions] ' + e.message); }
            cache.set(text, steps);
        }
        const steps = cache.get(text);
        return function (event) {
            for (const step of steps) {
                if (step.stop) return false;
                step.run(this, event);
            }
        };
    }

    // ── Connecting handlers to elements ──────────────────────────────────
    // Setting el.onclick (not addEventListener) keeps the old behaviour: page code
    // can still replace a handler by assigning its own.
    const SELECTOR = EVENTS.map(e => `[data-on${e}]`).join(',') + ',[data-onenter]';

    function bind(el) {
        for (const type of EVENTS) {
            const text = el.getAttribute('data-on' + type);
            if (text !== null && !el['on' + type]) el['on' + type] = handler(text);
        }
        const enter = el.getAttribute('data-onenter');
        if (enter !== null && !el.onkeypress) {
            const run = handler(enter);
            el.onkeypress = function (event) {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                run.call(this, event);
            };
        }
    }

    function bindTree(node) {
        if (node.nodeType !== 1) return;
        if (node.matches(SELECTOR)) bind(node);
        node.querySelectorAll(SELECTOR).forEach(bind);
    }

    // Runs right after the page or a script adds elements, before any event can fire.
    new MutationObserver(changes => {
        for (const change of changes) change.addedNodes.forEach(bindTree);
    }).observe(document, { childList: true, subtree: true });
    bindTree(document.documentElement);

    // Makes any value safe to place inside a data-on... attribute.
    window.jsArg = function (value) {
        return JSON.stringify(String(value === null || value === undefined ? '' : value))
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    };

    // Used by the automated tests.
    window.__actions = { parse, ALLOWED, HELPERS };
})();
