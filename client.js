window.__ModuleLoader__.load({
  id: '@alephzhao/dsh-session-delete',
  factory: function (require) {
    'use strict';

    const React = require('react');
    const h = React.createElement;

    let createPortal = null;
    try {
      const reactDom = require('react-dom');
      if (reactDom && typeof reactDom.createPortal === 'function') {
        createPortal = reactDom.createPortal;
      }
    } catch (_) {
      createPortal = null;
    }

    const DELETE_ENDPOINT = '/__dsh-session-delete/delete';
    const RELOAD_DELAY_MS = 200;
    const instanceId = 'dsh-session-delete-' + Math.random().toString(36).slice(2, 10);
    const TITLE_ID = instanceId + '-title';
    const DESC_ID = instanceId + '-desc';
    const ERROR_ID = instanceId + '-error';

    const STRINGS = {
      zh: {
        rowLabel: '删除会话',
        menuLabel: '删除会话',
        dialogTitle: '删除会话？',
        sessionLabel: '会话',
        sessionIdLabel: '会话 ID',
        warningIrreversible: '此操作会永久删除该会话的本地聊天记录，且无法恢复。',
        warningFiles: '工作区中的文件不会受到影响。',
        cancel: '取消',
        confirm: '删除',
        deleting: '正在删除…',
        deleted: '已删除',
        busyStatus: '正在删除会话…',
        doneStatus: '会话已删除，正在刷新页面…',
        current: '无法删除当前正在查看的会话。请先切换到其他会话，然后重试。',
        inUse: '该会话仍在运行或正被占用，无法删除。请先停止运行并切换到其他会话；如果是安装或重载插件前已打开的旧会话，请重启 DSH 后重试。',
        failed: '删除会话失败，请重试。',
        network: '无法连接到 DSH 主机。请确认 DSH 仍在运行，然后重试。',
      },
      en: {
        rowLabel: 'Delete session',
        menuLabel: 'Delete session',
        dialogTitle: 'Delete session?',
        sessionLabel: 'Session',
        sessionIdLabel: 'Session ID',
        warningIrreversible: 'This permanently deletes the session\u2019s local chat history and cannot be undone.',
        warningFiles: 'Files in the workspace are not affected.',
        cancel: 'Cancel',
        confirm: 'Delete',
        deleting: 'Deleting…',
        deleted: 'Deleted',
        busyStatus: 'Deleting the session…',
        doneStatus: 'Session deleted. Reloading…',
        current: 'This is the session you are currently viewing. Switch to another session, then try again.',
        inUse: 'This session is still running or in use and cannot be deleted. Stop it and switch to another session first; if it was opened before the plugin was installed or reloaded, restart DSH and try again.',
        failed: 'Failed to delete the session. Please try again.',
        network: 'Could not reach the DSH host. Make sure DSH is still running, then try again.',
      },
    };

    function currentLanguage() {
      try {
        let lang = '';
        if (typeof document !== 'undefined') {
          if (document.documentElement) {
            lang = document.documentElement.getAttribute('lang') || document.documentElement.lang || '';
          }
          if (!lang && document.body) {
            lang = document.body.getAttribute('lang') || '';
          }
        }
        if (!lang && typeof navigator !== 'undefined') {
          lang = navigator.language || (navigator.languages && navigator.languages[0]) || '';
        }
        return /^zh(?:[-_]|$)/i.test(String(lang)) ? 'zh' : 'en';
      } catch (_) {
        return 'en';
      }
    }

    function strings() {
      return STRINGS[currentLanguage()] || STRINGS.en;
    }

    /* ------------------------------------------------------------------ *
     * Current session identity
     *
     * The Host needs to know which session the page is showing so it can
     * refuse deleting it. The sidebar and the session service both expose
     * this; the service is authoritative and also works while a panel is
     * covering the conversation. The DOM check mirrors the row highlight and
     * is only a fallback for a moment when the service has no row yet.
     * ------------------------------------------------------------------ */

    let appContext = null;

    function currentSessionIdFromService(sessions) {
      try {
        const list = sessions && sessions.list;
        const state = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
        if (!state || !state.byId || typeof state.byId !== 'object') return null;
        const rows = Object.keys(state.byId).map(function (id) {
          return state.byId[id];
        });
        let row = null;
        for (let i = 0; i < rows.length; i += 1) {
          const candidate = rows[i];
          if (
            candidate &&
            candidate.retainedBy &&
            typeof candidate.retainedBy.mainView === 'number' &&
            candidate.retainedBy.mainView > 0
          ) {
            row = candidate;
            break;
          }
        }
        const seen = new Set();
        while (
          row &&
          (row.origin === 'subagent' || row.origin === 'side') &&
          row.parentId &&
          !seen.has(row.id)
        ) {
          seen.add(row.id);
          const parent = state.byId[row.parentId];
          if (!parent) break;
          row = parent;
        }
        return row && typeof row.id === 'string' && row.id ? row.id : null;
      } catch (_) {
        return null;
      }
    }

    function currentSessionIdFromDom() {
      try {
        if (typeof document === 'undefined') return null;
        const nodes = document.querySelectorAll('[data-row-key^="session:"][aria-selected="true"]');
        for (let i = 0; i < nodes.length; i += 1) {
          const key = nodes[i].getAttribute('data-row-key') || '';
          if (key.indexOf('session:') === 0 && key.length > 'session:'.length) {
            return key.slice('session:'.length);
          }
        }
      } catch (_) {
        /* ignore */
      }
      return null;
    }

    function getCurrentSessionId() {
      if (appContext) {
        let sessions = null;
        try {
          if (typeof appContext.get === 'function') sessions = appContext.get('sessions');
        } catch (_) {
          sessions = null;
        }
        if (!sessions) {
          try {
            sessions = appContext.sessions;
          } catch (_) {
            sessions = null;
          }
        }
        const fromService = currentSessionIdFromService(sessions);
        if (fromService) return fromService;
      }
      return currentSessionIdFromDom();
    }

    /* ------------------------------------------------------------------ *
     * Dialog store
     * ------------------------------------------------------------------ */

    const store = {
      state: { target: null, phase: 'idle', error: null },
      listeners: new Set(),
      subscribe: function (listener) {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      },
      set: function (patch) {
        this.state = Object.assign({}, this.state, patch);
        this.listeners.forEach(function (listener) {
          try {
            listener();
          } catch (_) {
            /* keep notifying the other subscribers */
          }
        });
      },
    };

    function useStoreState() {
      const [state, setState] = React.useState(store.state);
      React.useEffect(function () {
        let active = true;
        const unsubscribe = store.subscribe(function () {
          if (active) setState(store.state);
        });
        setState(store.state);
        return function () {
          active = false;
          unsubscribe();
        };
      }, []);
      return state;
    }

    let reloadTimer = null;

    function clearReloadTimer() {
      if (reloadTimer !== null) {
        try {
          window.clearTimeout(reloadTimer);
        } catch (_) {
          /* ignore */
        }
        reloadTimer = null;
      }
    }

    function reloadPage() {
      reloadTimer = null;
      try {
        window.location.reload();
      } catch (_) {
        try {
          window.location.href = window.location.href;
        } catch (__) {
          /* ignore */
        }
      }
    }

    function openDialog(target, trigger) {
      if (!target || typeof target.sessionId !== 'string' || !target.sessionId) return;
      if (store.state.phase === 'busy') return;
      clearReloadTimer();
      let returnFocus = trigger || null;
      if (!returnFocus && typeof document !== 'undefined') returnFocus = document.activeElement || null;
      store.set({
        target: {
          sessionId: target.sessionId,
          displayTitle: typeof target.displayTitle === 'string' ? target.displayTitle : '',
          returnFocus: returnFocus,
        },
        phase: 'idle',
        error: null,
      });
    }

    function closeDialog() {
      if (store.state.phase === 'busy') return;
      clearReloadTimer();
      store.set({ target: null, phase: 'idle', error: null });
    }

    /* ------------------------------------------------------------------ *
     * Host request
     * ------------------------------------------------------------------ */

    function extractCode(payload) {
      if (!payload || typeof payload !== 'object') return '';
      const candidates = [
        payload.code,
        payload.errorCode,
        payload.reason,
        payload.type,
        payload.error && typeof payload.error === 'object' ? payload.error.code : null,
        typeof payload.error === 'string' ? payload.error : null,
      ];
      for (let i = 0; i < candidates.length; i += 1) {
        const value = candidates[i];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
      return '';
    }

    function extractMessage(payload) {
      if (typeof payload === 'string') return payload.trim().slice(0, 500);
      if (!payload || typeof payload !== 'object') return '';
      const candidates = [
        payload.message,
        payload.detail,
        payload.error && typeof payload.error === 'object' ? payload.error.message : null,
      ];
      for (let i = 0; i < candidates.length; i += 1) {
        const value = candidates[i];
        if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 500);
      }
      return '';
    }

    function classifyFailure(payload, status, code, message, targetIsCurrent) {
      const normalized = String(code || '').toUpperCase();
      const haystack = normalized + ' ' + String(message || '');

      if (normalized === 'FORBIDDEN' || status === 403 || /CURRENT[_\-\s]?SESSION/i.test(normalized)) {
        if (/REQUEST REJECTED|UNAUTHENTICATED|UNTRUSTED|\bAUTH/i.test(haystack)) return 'server';
        if (targetIsCurrent || /CURRENT/i.test(String(message || ''))) return 'current';
        return 'server';
      }
      if (normalized === 'IN_USE' || status === 409) return 'inUse';
      if (payload && typeof payload === 'object') {
        if (payload.inUse === true || payload.in_use === true) return 'inUse';
      }
      if (/IN[_\-\s]?USE|SESSION[_\-\s]?(?:ACTIVE|BUSY)/i.test(haystack)) return 'inUse';
      if (/CURRENT(?:LY)?[_\-\s]*(?:IN[_\-\s]?USE|SESSION|VIEW)|CURRENTLY IN USE/i.test(String(message || ''))) {
        return 'current';
      }
      return 'server';
    }

    async function readResponsePayload(response) {
      if (!response) return null;
      if (typeof response.text === 'function') {
        let text = null;
        try {
          text = await response.text();
        } catch (_) {
          text = null;
        }
        if (typeof text === 'string' && text.trim()) {
          try {
            return JSON.parse(text);
          } catch (_) {
            const trimmed = text.trim();
            if (trimmed.charAt(0) === '<') return null;
            return { message: trimmed.slice(0, 500) };
          }
        }
      }
      if (typeof response.json === 'function') {
        try {
          return await response.json();
        } catch (_) {
          return null;
        }
      }
      return null;
    }

    async function requestDelete(sessionId, currentSessionId) {
      let fetchImpl = null;
      try {
        if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
          fetchImpl = window.fetch.bind(window);
        } else if (typeof fetch === 'function') {
          fetchImpl = fetch;
        }
      } catch (_) {
        fetchImpl = null;
      }
      if (!fetchImpl) {
        return { ok: false, kind: 'network', code: '', message: 'fetch is unavailable', status: 0 };
      }

      let response;
      try {
        response = await fetchImpl(DELETE_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          credentials: 'same-origin',
          cache: 'no-store',
          body: JSON.stringify({ sessionId: sessionId, currentSessionId: currentSessionId || null }),
        });
      } catch (error) {
        return {
          ok: false,
          kind: 'network',
          code: '',
          message: error && error.message ? String(error.message) : '',
          status: 0,
        };
      }
      if (!response) {
        return { ok: false, kind: 'network', code: '', message: '', status: 0 };
      }

      const status = typeof response.status === 'number' ? response.status : 0;
      const httpOk = typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300;
      const payload = await readResponsePayload(response);

      let failed = !httpOk;
      if (!failed && payload && typeof payload === 'object') {
        if (payload.ok === false || payload.success === false || payload.deleted === false) failed = true;
        if (
          payload.error !== undefined &&
          payload.error !== null &&
          payload.error !== false &&
          payload.error !== ''
        ) {
          failed = true;
        }
      }

      if (failed) {
        const code = extractCode(payload);
        let message = extractMessage(payload);
        if (message && message === code) message = '';
        const kind = classifyFailure(payload, status, code, message, currentSessionId === sessionId);
        return {
          ok: false,
          kind: kind,
          code: code,
          message: message,
          status: status,
        };
      }
      return { ok: true };
    }

    async function performDelete() {
      const snapshot = store.state;
      if (snapshot.phase === 'busy' || snapshot.phase === 'done') return;
      if (!snapshot.target || !snapshot.target.sessionId) return;
      const sessionId = snapshot.target.sessionId;
      const currentSessionId = getCurrentSessionId();
      store.set({ phase: 'busy', error: null });

      let result;
      try {
        result = await requestDelete(sessionId, currentSessionId);
      } catch (error) {
        result = {
          ok: false,
          kind: 'network',
          code: '',
          message: error && error.message ? String(error.message) : '',
          status: 0,
        };
      }

      const latest = store.state;
      if (!latest.target || latest.target.sessionId !== sessionId) return;

      if (result.ok) {
        store.set({ phase: 'done', error: null });
        clearReloadTimer();
        reloadTimer = window.setTimeout(reloadPage, RELOAD_DELAY_MS);
      } else {
        store.set({
          phase: 'idle',
          error: {
            kind: result.kind || 'server',
            code: result.code || '',
            message: result.message || '',
            status: result.status || 0,
          },
        });
      }
    }

    function errorMessageFor(error, t) {
      if (!error) return null;
      if (error.kind === 'current') return { title: t.current, detail: '' };
      if (error.kind === 'inUse') return { title: t.inUse, detail: '' };
      if (error.kind === 'network') return { title: t.network, detail: '' };
      const parts = [];
      if (error.message && error.message !== error.code) parts.push(error.message);
      else if (error.code) parts.push(error.code);
      if (error.status) parts.push('HTTP ' + error.status);
      return { title: t.failed, detail: parts.join(' \u00b7 ') };
    }

    /* ------------------------------------------------------------------ *
     * Icons and shared styles
     * ------------------------------------------------------------------ */

    function TrashIcon(props) {
      const size = props && props.size ? props.size : 14;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block', flex: 'none' },
        },
        h('path', {
          d: 'M2.5 4.5h11M6 4.5V3.4c0-.5.4-.9.9-.9h2.2c.5 0 .9.4.9.9v1.1M3.9 4.5l.6 8.1c.05.66.6 1.16 1.26 1.16h4.48c.66 0 1.21-.5 1.26-1.16l.6-8.1M6.6 7.2v3.6M9.4 7.2v3.6',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        })
      );
    }

    const OVERLAY_STYLE = {
      position: 'fixed',
      inset: 0,
      zIndex: 2147483000,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      boxSizing: 'border-box',
      background: 'var(--dsw-alias-bg-mask-1)',
      WebkitBackdropFilter: 'var(--dsw-mask-blur, blur(2px))',
      backdropFilter: 'var(--dsw-mask-blur, blur(2px))',
    };

    const PANEL_STYLE = {
      position: 'relative',
      zIndex: 1,
      boxSizing: 'border-box',
      display: 'flex',
      flexDirection: 'column',
      width: 'min(440px, 100%)',
      maxHeight: '100%',
      overflowX: 'hidden',
      overflowY: 'auto',
      padding: '0 0 24px',
      borderRadius: 'var(--dsw-radius-panel)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      boxShadow: 'var(--dsw-elevation-prominent)',
      outline: 'none',
      fontFamily: 'var(--dsw-font-family, inherit)',
    };

    const HEADER_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '22px 24px 12px',
    };

    const TITLE_STYLE = {
      margin: 0,
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '16px',
      fontWeight: 500,
      lineHeight: '24px',
    };

    const BODY_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      padding: '0 24px',
    };

    const TARGET_BOX_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      minWidth: 0,
      padding: '10px 12px',
      boxSizing: 'border-box',
      borderRadius: 'var(--dsw-radius-sm)',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-base)',
    };

    const TARGET_LABEL_STYLE = {
      color: 'var(--dsw-alias-label-tertiary)',
      fontSize: '12px',
      lineHeight: '18px',
    };

    const TARGET_TITLE_STYLE = {
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '14px',
      fontWeight: 500,
      lineHeight: '22px',
      overflowWrap: 'anywhere',
      wordBreak: 'break-word',
      whiteSpace: 'pre-wrap',
    };

    const TARGET_ID_STYLE = {
      color: 'var(--dsw-alias-label-tertiary)',
      fontSize: '12px',
      lineHeight: '18px',
      overflowWrap: 'anywhere',
      wordBreak: 'break-word',
    };

    const WARNING_LIST_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      margin: 0,
      padding: 0,
      listStyle: 'none',
    };

    const WARNING_ITEM_STYLE = {
      display: 'flex',
      alignItems: 'flex-start',
      gap: '8px',
      margin: 0,
      fontSize: '13px',
      lineHeight: '20px',
    };

    const WARNING_DOT_STYLE = {
      flex: 'none',
      width: '5px',
      height: '5px',
      marginTop: '7.5px',
      borderRadius: '999px',
    };

    const ERROR_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      padding: '10px 12px',
      borderRadius: 'var(--dsw-radius-sm)',
      background: 'var(--dsw-alias-interactive-bg-hover-danger)',
      color: 'var(--dsw-alias-state-error-primary)',
      fontSize: '13px',
      lineHeight: '20px',
      outline: 'none',
      overflowWrap: 'anywhere',
    };

    const FOOTER_STYLE = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'flex-end',
      flexWrap: 'wrap',
      gap: '8px',
      padding: '20px 24px 0',
    };

    const STATUS_STYLE = {
      marginRight: 'auto',
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: '12px',
      lineHeight: '18px',
    };

    function buttonStyle(kind, options) {
      const base = {
        boxSizing: 'border-box',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '36px',
        minWidth: '72px',
        padding: '0 14px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        fontFamily: 'inherit',
        fontSize: '14px',
        fontWeight: 400,
        lineHeight: '22px',
        cursor: options.disabled ? 'not-allowed' : 'pointer',
        opacity: options.disabled ? 0.4 : options.hover ? 0.92 : 1,
        outline: 'none',
        transition: 'background-color 120ms ease, opacity 120ms ease',
      };

      if (kind === 'cancel') {
        return Object.assign(base, {
          background: options.hover ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
          color: 'var(--dsw-alias-label-primary)',
          boxShadow:
            'inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3)',
          outline: options.focused ? '2px solid var(--dsw-focus-ring-color)' : 'none',
          outlineOffset: '2px',
        });
      }

      return Object.assign(base, {
        background: 'var(--dsw-alias-state-error-primary)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        outline: options.focused ? '2px solid var(--dsw-focus-ring-color)' : 'none',
        outlineOffset: '2px',
      });
    }

    function renderPortal(node) {
      try {
        if (
          typeof createPortal === 'function' &&
          typeof document !== 'undefined' &&
          document.body
        ) {
          return createPortal(node, document.body);
        }
      } catch (_) {
        /* fall back to rendering inside the overlay slot */
      }
      return node;
    }

    /* ------------------------------------------------------------------ *
     * Sidebar row action
     * ------------------------------------------------------------------ */

    function SessionDeleteRowAction(props) {
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      const sessionId = props && props.sessionId;
      const displayTitle = props && props.displayTitle;
      if (!sessionId) return null;
      const t = strings();
      const label = t.rowLabel;

      const style = {
        boxSizing: 'border-box',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        width: '24px',
        height: '24px',
        margin: '-4px',
        padding: 0,
        border: 'none',
        borderRadius: 'var(--dsw-radius-xs)',
        background: hovered ? 'var(--dsw-alias-interactive-bg-hover-danger)' : 'transparent',
        color:
          hovered || focused
            ? 'var(--dsw-alias-state-error-primary)'
            : 'var(--dsw-alias-label-tertiary)',
        cursor: 'pointer',
        outline: focused ? '2px solid var(--dsw-focus-ring-color)' : 'none',
        outlineOffset: '-2px',
        transition: 'background-color 120ms ease, color 120ms ease',
      };

      return h(
        'button',
        {
          type: 'button',
          className: 'dsh-session-delete-row-action',
          'data-dsh-session-delete': 'row',
          'data-session-id': sessionId,
          'aria-label': label,
          'aria-haspopup': 'dialog',
          title: label,
          style: style,
          onMouseEnter: function () {
            setHovered(true);
          },
          onMouseLeave: function () {
            setHovered(false);
          },
          onFocus: function () {
            setFocused(true);
          },
          onBlur: function () {
            setFocused(false);
          },
          onClick: function (event) {
            event.preventDefault();
            event.stopPropagation();
            const trigger = event.currentTarget;
            openDialog({ sessionId: sessionId, displayTitle: displayTitle }, trigger);
          },
        },
        TrashIcon({ size: 14 })
      );
    }

    /* ------------------------------------------------------------------ *
     * Session ellipsis menu item
     * ------------------------------------------------------------------ */

    function useMenuDismiss(useMenuOpenState) {
      let hookState;
      if (typeof useMenuOpenState === 'function') {
        try {
          hookState = useMenuOpenState();
        } catch (_) {
          hookState = null;
        }
      }
      if (hookState && typeof hookState[1] === 'function') return hookState[1];
      if (typeof hookState === 'function') return hookState;
      return null;
    }

    function SessionDeleteMenuItem(props) {
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      const sessionId = props && props.sessionId;
      const displayTitle = props && props.displayTitle;
      const setMenuOpen = useMenuDismiss(props && props.useMenuOpenState);
      if (!sessionId) return null;
      const t = strings();
      const label = t.menuLabel;

      const style = {
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        width: '100%',
        minHeight: '32px',
        margin: 0,
        padding: '6px 10px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-sm)',
        background: hovered ? 'var(--dsw-alias-interactive-bg-hover-danger)' : 'transparent',
        color: 'var(--dsw-alias-state-error-primary)',
        fontFamily: 'inherit',
        fontSize: '13px',
        fontWeight: 400,
        lineHeight: '20px',
        textAlign: 'left',
        cursor: 'pointer',
        outline: focused ? '2px solid var(--dsw-focus-ring-color)' : 'none',
        outlineOffset: '-2px',
        transition: 'background-color 120ms ease',
      };

      return h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dsh-session-delete-menu-item',
          'data-dsh-session-delete': 'menu',
          'data-session-id': sessionId,
          'aria-haspopup': 'dialog',
          style: style,
          onMouseEnter: function () {
            setHovered(true);
          },
          onMouseLeave: function () {
            setHovered(false);
          },
          onFocus: function () {
            setFocused(true);
          },
          onBlur: function () {
            setFocused(false);
          },
          onClick: function (event) {
            event.preventDefault();
            event.stopPropagation();
            const trigger = event.currentTarget;
            if (setMenuOpen) {
              try {
                setMenuOpen(false);
              } catch (_) {
                /* the dialog can still open if the menu state is already gone */
              }
            } else if (props && typeof props.dismiss === 'function') {
              try {
                props.dismiss();
              } catch (_) {
                /* ignore */
              }
            }
            openDialog({ sessionId: sessionId, displayTitle: displayTitle }, trigger);
          },
        },
        TrashIcon({ size: 15 }),
        h('span', null, label)
      );
    }

    /* ------------------------------------------------------------------ *
     * Confirmation dialog host
     * ------------------------------------------------------------------ */

    function focusElement(element) {
      if (!element || typeof element.focus !== 'function') return;
      try {
        element.focus({ preventScroll: true });
      } catch (_) {
        try {
          element.focus();
        } catch (__) {
          /* ignore */
        }
      }
    }

    function getFocusable(panel) {
      if (!panel) return [];
      const nodes = panel.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      return Array.prototype.slice.call(nodes).filter(function (node) {
        return node.getAttribute('aria-hidden') !== 'true';
      });
    }

    function SessionDeleteDialogHost() {
      const state = useStoreState();
      const [hoveredButton, setHoveredButton] = React.useState('');
      const [focusedButton, setFocusedButton] = React.useState('');
      const panelRef = React.useRef(null);
      const cancelRef = React.useRef(null);
      const errorRef = React.useRef(null);
      const target = state.target;
      const phase = state.phase;
      const busy = phase === 'busy';
      const done = phase === 'done';
      const locked = busy || done;
      const busyRef = React.useRef(busy);
      busyRef.current = busy;

      React.useEffect(
        function () {
          if (!target) return undefined;
          const panel = panelRef.current;

          focusElement(cancelRef.current);

          function onKeyDown(event) {
            const key = event.key;
            if (key === 'Escape' || key === 'Esc' || event.keyCode === 27) {
              event.preventDefault();
              event.stopPropagation();
              if (typeof event.stopImmediatePropagation === 'function') {
                event.stopImmediatePropagation();
              }
              if (!busyRef.current) closeDialog();
              return;
            }
            if (key !== 'Tab' && event.keyCode !== 9) return;
            const currentPanel = panelRef.current;
            if (!currentPanel) return;
            const focusables = getFocusable(currentPanel);
            if (!focusables.length) {
              event.preventDefault();
              focusElement(currentPanel);
              return;
            }
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = document.activeElement;
            const index = focusables.indexOf(active);
            if (event.shiftKey) {
              if (index === -1 || index === 0) {
                event.preventDefault();
                focusElement(last);
              }
            } else if (index === -1 || index === focusables.length - 1) {
              event.preventDefault();
              focusElement(first);
            }
          }

          function onFocusIn(event) {
            const currentPanel = panelRef.current;
            if (!currentPanel) return;
            if (currentPanel.contains(event.target)) return;
            const cancel = cancelRef.current;
            if (cancel && !cancel.disabled) focusElement(cancel);
            else focusElement(currentPanel);
          }

          document.addEventListener('keydown', onKeyDown, true);
          document.addEventListener('focusin', onFocusIn, true);

          return function () {
            document.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('focusin', onFocusIn, true);
            const restore = target.returnFocus;
            if (restore && restore.isConnected !== false) focusElement(restore);
          };
        },
        [target]
      );

      React.useEffect(
        function () {
          if (state.error) focusElement(errorRef.current);
        },
        [state.error]
      );

      if (!target) return null;

      const lang = currentLanguage();
      const t = strings();
      const displayTitle = target.displayTitle && target.displayTitle.length ? target.displayTitle : target.sessionId;
      const errorText = errorMessageFor(state.error, t);
      const describedBy = errorText ? DESC_ID + ' ' + ERROR_ID : DESC_ID;
      const statusText = busy ? t.busyStatus : done ? t.doneStatus : '';
      const deleteLabel = done ? t.deleted : busy ? t.deleting : t.confirm;

      const cancelStyle = buttonStyle('cancel', {
        disabled: locked,
        hover: hoveredButton === 'cancel' && !locked,
        focused: focusedButton === 'cancel',
      });
      const deleteStyle = buttonStyle('delete', {
        disabled: locked,
        hover: hoveredButton === 'delete' && !locked,
        focused: focusedButton === 'delete',
      });

      const node = h(
        'div',
        {
          'data-dsh-session-delete': 'overlay',
          lang: lang === 'zh' ? 'zh-CN' : 'en',
          style: OVERLAY_STYLE,
          onPointerDown: function (event) {
            if (event.target === event.currentTarget && !busyRef.current) closeDialog();
          },
        },
        h(
          'div',
          {
            ref: panelRef,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': TITLE_ID,
            'aria-describedby': describedBy,
            'aria-busy': busy ? 'true' : 'false',
            'data-dsh-session-delete': 'dialog',
            'data-session-id': target.sessionId,
            tabIndex: -1,
            style: PANEL_STYLE,
          },
          h(
            'div',
            { style: HEADER_STYLE },
            h(
              'span',
              {
                'aria-hidden': 'true',
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flex: 'none',
                  width: '28px',
                  height: '28px',
                  borderRadius: 'var(--dsw-radius-sm)',
                  background: 'var(--dsw-alias-interactive-bg-hover-danger)',
                  color: 'var(--dsw-alias-state-error-primary)',
                },
              },
              TrashIcon({ size: 17 })
            ),
            h('h2', { id: TITLE_ID, style: TITLE_STYLE }, t.dialogTitle)
          ),
          h(
            'div',
            { id: DESC_ID, style: BODY_STYLE },
            h(
              'div',
              { style: TARGET_BOX_STYLE },
              h('span', { style: TARGET_LABEL_STYLE }, t.sessionLabel),
              h('span', { style: TARGET_TITLE_STYLE }, displayTitle),
              h(
                'span',
                { style: TARGET_ID_STYLE },
                t.sessionIdLabel + ': ' + target.sessionId
              )
            ),
            h(
              'ul',
              { style: WARNING_LIST_STYLE },
              h(
                'li',
                {
                  style: Object.assign({}, WARNING_ITEM_STYLE, {
                    color: 'var(--dsw-alias-label-primary)',
                  }),
                },
                h('span', {
                  'aria-hidden': 'true',
                  style: Object.assign({}, WARNING_DOT_STYLE, {
                    background: 'var(--dsw-alias-state-error-primary)',
                  }),
                }),
                h('span', null, t.warningIrreversible)
              ),
              h(
                'li',
                {
                  style: Object.assign({}, WARNING_ITEM_STYLE, {
                    color: 'var(--dsw-alias-label-secondary)',
                  }),
                },
                h('span', {
                  'aria-hidden': 'true',
                  style: Object.assign({}, WARNING_DOT_STYLE, {
                    background: 'var(--dsw-alias-label-tertiary)',
                  }),
                }),
                h('span', null, t.warningFiles)
              )
            ),
            errorText
              ? h(
                  'div',
                  {
                    ref: errorRef,
                    id: ERROR_ID,
                    role: 'alert',
                    'aria-atomic': 'true',
                    tabIndex: -1,
                    'data-dsh-session-delete': 'error',
                    style: ERROR_STYLE,
                  },
                  h('span', { style: { fontWeight: 500 } }, errorText.title),
                  errorText.detail
                    ? h(
                        'span',
                        {
                          style: {
                            color: 'var(--dsw-alias-label-secondary)',
                            fontSize: '12px',
                            lineHeight: '18px',
                          },
                        },
                        errorText.detail
                      )
                    : null
                )
              : null
          ),
          h(
            'div',
            { style: FOOTER_STYLE },
            statusText
              ? h(
                  'div',
                  {
                    role: 'status',
                    'aria-live': 'polite',
                    'data-dsh-session-delete': 'status',
                    style: STATUS_STYLE,
                  },
                  statusText
                )
              : null,
            h(
              'button',
              {
                ref: cancelRef,
                type: 'button',
                autoFocus: true,
                'data-dsh-session-delete': 'cancel',
                style: cancelStyle,
                disabled: locked,
                onMouseEnter: function () {
                  setHoveredButton('cancel');
                },
                onMouseLeave: function () {
                  setHoveredButton('');
                },
                onFocus: function () {
                  setFocusedButton('cancel');
                },
                onBlur: function () {
                  setFocusedButton('');
                },
                onClick: function (event) {
                  event.preventDefault();
                  event.stopPropagation();
                  closeDialog();
                },
              },
              t.cancel
            ),
            h(
              'button',
              {
                type: 'button',
                'data-dsh-session-delete': 'confirm',
                'data-session-id': target.sessionId,
                style: deleteStyle,
                disabled: locked,
                'aria-busy': busy ? 'true' : 'false',
                onMouseEnter: function () {
                  setHoveredButton('delete');
                },
                onMouseLeave: function () {
                  setHoveredButton('');
                },
                onFocus: function () {
                  setFocusedButton('delete');
                },
                onBlur: function () {
                  setFocusedButton('');
                },
                onClick: function (event) {
                  event.preventDefault();
                  event.stopPropagation();
                  void performDelete();
                },
              },
              deleteLabel
            )
          )
        )
      );

      return renderPortal(node);
    }

    /* ------------------------------------------------------------------ *
     * Plugin entry
     * ------------------------------------------------------------------ */

    function apply(ctx) {
      appContext = ctx;

      ctx.slots.inject('sidebar.workspaces.session.row.action', function () {
        return ctx.slots.register(
          {
            name: 'sidebar.workspaces.session.row.action',
            id: 'dsh-session-delete.row',
            order: 300,
          },
          SessionDeleteRowAction
        );
      });

      ctx.slots.inject('sidebar.workspaces.session.menu.item', function () {
        return ctx.slots.register(
          {
            name: 'sidebar.workspaces.session.menu.item',
            id: 'dsh-session-delete.menu',
            order: 500,
          },
          SessionDeleteMenuItem
        );
      });

      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register(
          {
            name: 'shell.overlay',
            id: 'dsh-session-delete.dialog',
            order: 1000,
          },
          SessionDeleteDialogHost
        );
      });
    }

    return {
      inject: ['slots', 'sessions'],
      apply: apply,
    };
  },
});
