/**
 * @alephzhao/dsh-session-delete - Host half.
 *
 * DeepSeek Harness (DSH) 0.3.0-rc.4 ships no session-delete API: the
 * persistence service only creates, opens, flushes, stats and lists session
 * logs, and the API session controller only has an `api-session/removed`
 * notification that is driven by an actual live session disposal. This module
 * adds a deliberately narrow, self-contained local delete endpoint on top of
 * the running Host's own services:
 *
 *   POST /__dsh-session-delete/delete
 *   Content-Type: application/json
 *   { "sessionId": "<id>", "currentSessionId": "<id or null>" }
 *
 * Safety model (permanent deletion, no trash):
 *   - the route is a regular authenticated `webServer` route (`auth` default
 *     `required`), so DSH's browser-session authentication and the
 *     composition's Host/Origin fence already apply before the handler runs;
 *   - the handler re-checks the connection's `requestRejection` fence when the
 *     installed Host exposes it, then enforces its own loopback / bind-host,
 *     Host and Origin gate (same rules the bundled dsh-notify-me plugin uses
 *     for its local bridge routes);
 *   - the body is capped, must be JSON, and carries a single strictly
 *     validated session id plus the caller's currently viewed session id;
 *   - the session being viewed, any running Agent, any live child session, and
 *     any session whose JSONL cross-process write lease is held elsewhere are
 *     refused with IN_USE. An idle, non-current Agent is closed first through
 *     the public AgentHandle captured by this plugin and its owning lifecycle
 *     (the controller otherwise keeps resumed Agents resident until Host end);
 *   - the target is resolved from the Host's own `sessionPersistence.stat()`
 *     snapshot (never from the raw request id) and the directory to remove is
 *     verified to be exactly
 *         <persistence.root>/<projectDir>/<sessionId>/
 *     and a plain directory, before anything is renamed or removed;
 *   - workspace membership/archive/pin references, the auto-resume marker, and the
 *     stored projection checkpoint are cleaned best-effort afterwards.
 *
 * Known limitations are documented at the bottom of this file and in README.
 */
import { randomBytes } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'

export const name = 'dsh-session-delete'
export const ROUTE = '/__dsh-session-delete/delete'
export const MAX_BODY_BYTES = 8 * 1024

const ERROR_STATUS = {
  BAD_REQUEST: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  IN_USE: 409,
  UNAVAILABLE: 503,
  INTERNAL: 500,
}

/** Session ids are generated as `session-<uuid>` or a bare uuid; keep the fence tight. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
const PROJECT_DIR_PATTERN = /^--.+--$/

/**
 * DSH's Session controller discards the AgentHandle returned by
 * `ctx.agents.resume()` / `.create()`. A non-current Session that was opened
 * during this Host run therefore stays live (and its JSONL write lease stays
 * held) even after the user switches away. `AgentHandle.dispose()` is the
 * public, graceful teardown for exactly that Agent (cancel with cause
 * `disposed`, drain, close the writable data handle, detach from both
 * registries, release the write lease).
 *
 * Capture those handles at the public registry boundary so the delete flow can
 * close an idle, non-current Agent through its owning lifecycle instead of
 * reaching into private fields or killing the whole Host. The map is shared
 * across plugin hot reloads so an already captured handle remains available.
 */
const LIVE_HANDLES_KEY = Symbol.for('@alephzhao/dsh-session-delete/live-handles/v1')
function liveHandles() {
  const existing = globalThis[LIVE_HANDLES_KEY]
  if (existing && existing.handles instanceof Map) return existing.handles
  const handles = new Map()
  try {
    Object.defineProperty(globalThis, LIVE_HANDLES_KEY, {
      value: { handles },
      configurable: true,
    })
  } catch {
    // A sealed global still works through the returned map for this module.
  }
  return handles
}

const liveHandlesForHost = liveHandles()

/** Observe public AgentRegistry create/resume results without changing them. */
function captureAgentHandles(ctx, handles) {
  const agents = serviceOf(ctx, 'agents')
  if (!agents) return () => {}
  const restore = []
  for (const method of ['create', 'resume', 'createFromData']) {
    let original
    try {
      original = agents[method]
    } catch {
      continue
    }
    if (typeof original !== 'function') continue
    const wrapper = async function (...args) {
      const handle = await original.apply(this, args)
      try {
        const id = handle && handle.agent && handle.agent.id
        if (typeof id === 'string' && typeof handle.dispose === 'function') {
          handles.set(id, handle)
        }
      } catch {
        // Capturing is best-effort; never alter the caller's result.
      }
      return handle
    }
    try {
      Object.defineProperty(agents, method, {
        value: wrapper,
        configurable: true,
        writable: true,
      })
      if (agents[method] === wrapper) restore.push({ method, original })
    } catch {
      // Some service proxies refuse own-property overrides; all other
      // protection still applies and the user can restart DSH to go cold.
    }
  }
  return () => {
    for (const { method, original } of restore.reverse()) {
      try {
        if (agents[method] && agents[method].name === 'wrapper') {
          Object.defineProperty(agents, method, {
            value: original,
            configurable: true,
            writable: true,
          })
        }
      } catch {
        // Restoring is best-effort during plugin unload.
      }
    }
  }
}

class DeleteError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'DeleteError'
    this.code = typeof code === 'string' && code in ERROR_STATUS ? code : 'INTERNAL'
    this.status = typeof options.status === 'number' ? options.status : ERROR_STATUS[this.code]
    if (options.cause !== undefined) this.cause = options.cause
  }
}

function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function log(ctx, level, text, error) {
  try {
    const logger = ctx && ctx.logger
    const fn = logger && logger[level]
    if (typeof fn === 'function') fn.call(logger, text, ...(error === undefined ? [] : [error]))
  } catch {
    // Logging is best-effort and must never change the HTTP outcome.
  }
}

/** Resolve a Host service without hard-depending on it at load time. */
function serviceOf(ctx, key) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(key)
      if (value !== undefined && value !== null) return value
    }
  } catch {
    // fall through to direct property access
  }
  try {
    return ctx[key]
  } catch {
    return undefined
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

async function closeIdleAgent(handle) {
  let timer
  try {
    await Promise.race([
      Promise.resolve(handle.dispose()),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new DeleteError('UNAVAILABLE', 'Closing the open session did not finish in time; it was not deleted.'))
        }, 15000)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
  } catch (error) {
    if (error instanceof DeleteError) throw error
    throw new DeleteError('UNAVAILABLE', `The open session could not be closed cleanly; it was not deleted: ${messageOf(error)}`)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/* ------------------------------------------------------------------------- */
/* Request fence: same shape as the bundled dsh-notify-me host bridge gate   */
/* ------------------------------------------------------------------------- */

function bareHostname(value) {
  let text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  const zone = text.indexOf('%')
  if (zone !== -1) text = text.slice(0, zone)
  return text
}

function isLoopbackHostname(value) {
  const text = bareHostname(value)
  if (text === 'localhost' || text === '::1') return true
  return /^127(?:\.\d{1,3}){3}$/.test(text)
}

function splitHost(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const bracketed = text.match(/^\[([^\]]+)\](?::(\d{1,5}))?$/)
  if (bracketed !== null) return { hostname: bracketed[1], port: bracketed[2] || '' }
  const plain = text.match(/^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/)
  if (plain === null) return null
  return { hostname: plain[1], port: plain[2] || '' }
}

function isBindAddress(hostname, bindHost) {
  if (typeof bindHost !== 'string' || bindHost.length === 0) return false
  const zone = bindHost.indexOf('%')
  const text = zone === -1 ? bindHost : bindHost.slice(0, zone)
  return bareHostname(hostname) === bareHostname(text)
}

function normalizeOrigin(value) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  return `${parsed.protocol}//${bareHostname(parsed.hostname)}${parsed.port.length > 0 ? ':' + parsed.port : ''}`
}

/**
 * Refuse a request that did not come from this machine's own DSH page.
 * @returns {string | null} short refusal reason, or null when admitted.
 */
function gateRequest(req, options) {
  const bindHost = options && options.bindHost
  const remote = String(req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '').replace(/^::ffff:/i, '')
  if (!isLoopbackHostname(remote) && !isBindAddress(remote, bindHost)) return 'bad-remote'

  const headers = req.headers || {}
  const host = splitHost(headers.host)
  if (host === null) return 'bad-host'
  const hostname = bareHostname(host.hostname)
  if (!isLoopbackHostname(hostname) && !isBindAddress(hostname, bindHost)) return 'bad-host'

  const origin = headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return null
  if (origin === 'dsh-app://app') return null // the desktop page, if the shell does not strip it
  const parsed = normalizeOrigin(origin)
  if (parsed === null) return 'cross-origin'
  const originUrl = new URL(origin)
  const originPort = originUrl.port || (originUrl.protocol === 'https:' ? '443' : '80')
  const connectionPort = req.socket && req.socket.encrypted === true ? '443' : '80'
  if (bareHostname(originUrl.hostname) !== hostname) return 'cross-origin'
  if (originPort !== (host.port || connectionPort)) return 'cross-origin'
  return null
}

/**
 * Use the composition's own fence first (when the installed Host has one),
 * then fall back to the local gate. Fails closed.
 */
function guardRequest(req, shared) {
  let connection
  try {
    connection = shared.getConnection()
  } catch {
    connection = undefined
  }
  if (connection !== undefined && connection !== null && typeof connection.requestRejection === 'function') {
    let status
    try {
      status = connection.requestRejection(req)
    } catch {
      status = 403
    }
    if (typeof status === 'number') {
      return { status, reason: status === 401 ? 'unauthenticated' : 'untrusted' }
    }
  }
  const refusal = gateRequest(req, { bindHost: shared.bindHost })
  return refusal === null ? null : { status: 403, reason: refusal }
}

/* ------------------------------------------------------------------------- */
/* HTTP helpers                                                              */
/* ------------------------------------------------------------------------- */

function sendJson(res, status, body) {
  if (!res || res.writableEnded === true || res.headersSent === true) return
  let payload
  try {
    payload = Buffer.from(JSON.stringify(body), 'utf8')
  } catch {
    payload = Buffer.from('{"ok":false,"code":"INTERNAL","message":"Response could not be encoded."}', 'utf8')
  }
  try {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('content-length', String(payload.length))
    res.end(payload)
  } catch {
    try {
      res.destroy()
    } catch {
      // nothing else to do
    }
  }
}

function isJsonContentType(value) {
  if (typeof value !== 'string') return false
  const semi = value.indexOf(';')
  const type = (semi === -1 ? value : value.slice(0, semi)).trim().toLowerCase()
  return type === 'application/json'
}

/** Read at most `limit` bytes. Resolves with `{ok:true,text}` or a reason. */
function readBody(req, limit) {
  return new Promise((resolve) => {
    let settled = false
    let size = 0
    const chunks = []
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    req.on('data', (chunk) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > limit) {
        finish({ ok: false, tooLarge: true })
        try {
          req.resume()
        } catch {
          // ignore drain failure
        }
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') })
    })
    req.on('error', () => finish({ ok: false, reason: 'error' }))
    req.on('aborted', () => finish({ ok: false, reason: 'aborted' }))
    req.on('close', () => {
      if (!settled && req.complete !== true) finish({ ok: false, reason: 'closed' })
    })
  })
}

function parsePayload(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new DeleteError('BAD_REQUEST', 'Request body must be valid JSON.')
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new DeleteError('BAD_REQUEST', 'Request body must be a JSON object.')
  }
  for (const key of Object.keys(data)) {
    if (key !== 'sessionId' && key !== 'currentSessionId') {
      throw new DeleteError('BAD_REQUEST', `Unknown request field "${key}".`)
    }
  }
  const sessionId = data.sessionId
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new DeleteError('BAD_REQUEST', 'sessionId must be a non-empty string.')
  }
  if (!ID_PATTERN.test(sessionId)) {
    throw new DeleteError('BAD_REQUEST', 'sessionId has an invalid format.')
  }
  let currentSessionId = data.currentSessionId
  if (currentSessionId !== undefined && currentSessionId !== null && typeof currentSessionId !== 'string') {
    throw new DeleteError('BAD_REQUEST', 'currentSessionId must be a string or null.')
  }
  if (currentSessionId === '') currentSessionId = undefined
  if (typeof currentSessionId === 'string' && currentSessionId.length > 200) {
    throw new DeleteError('BAD_REQUEST', 'currentSessionId is too long.')
  }
  return { sessionId, currentSessionId }
}

/* ------------------------------------------------------------------------- */
/* Deletion                                                                  */
/* ------------------------------------------------------------------------- */

function isAlreadyOwnedError(error) {
  if (!error) return false
  const name = typeof error.name === 'string' ? error.name : ''
  const code = typeof error.code === 'string' ? error.code : ''
  const text = messageOf(error)
  if (name === 'SessionAlreadyOwnedError') return true
  if (/already[-_ ]?owned/i.test(code)) return true
  return /already owned|already in use|is in use/i.test(text)
}

function isLockedError(error) {
  const code = error && typeof error.code === 'string' ? error.code : ''
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
}

function safeList(service, label) {
  if (typeof service.list !== 'function') return []
  let list
  try {
    list = service.list()
  } catch (error) {
    throw new DeleteError('UNAVAILABLE', `The Host could not inspect live ${label}.`, { cause: error })
  }
  return Array.isArray(list) ? list : []
}

function safeGet(service, id) {
  try {
    return service.get(id)
  } catch {
    return undefined
  }
}

/**
 * Verify that `livePath` is a per-session artifact directly inside
 * `<root>/<projectDir>/<sessionId>/` before anything is touched.
 */
async function resolveSessionDirectory(persistence, sessionId, livePath) {
  if (typeof livePath !== 'string' || livePath.length === 0) {
    throw new DeleteError('UNAVAILABLE', 'The session has no stored log location.')
  }
  const logPath = path.resolve(livePath)
  const dir = path.dirname(logPath)
  const base = path.basename(dir)
  if (base !== sessionId) {
    throw new DeleteError('INTERNAL', 'Unexpected session directory layout; refusing to delete.')
  }
  const parent = path.dirname(dir)
  const parentBase = path.basename(parent)
  if (parentBase !== '_no-cwd' && !PROJECT_DIR_PATTERN.test(parentBase)) {
    throw new DeleteError('INTERNAL', 'Unexpected session directory layout; refusing to delete.')
  }
  const root = typeof persistence.root === 'string' && persistence.root.length > 0 ? path.resolve(persistence.root) : undefined
  if (root !== undefined && path.dirname(parent) !== root) {
    throw new DeleteError('INTERNAL', 'The session directory is outside the session store; refusing to delete.')
  }
  let info
  try {
    info = await fsp.lstat(dir)
  } catch (error) {
    if (error && error.code === 'ENOENT') return { dir, exists: false }
    throw new DeleteError('INTERNAL', 'The session directory could not be inspected.', { cause: error })
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new DeleteError('INTERNAL', 'The session path is not a plain directory; refusing to delete.')
  }
  return { dir, exists: true }
}

/**
 * Best-effort removal of the references other Host services keep for a
 * session. Runs only after the session log directory is already gone, so a
 * failure here can leave at most a stale cache row (harmless: checkpoint
 * records are bound to the deleted log's identity, and the query index
 * reconciles itself from the persistence listing).
 */
async function cleanupArtifacts(ctx, sessionId, warnings) {
  const result = {
    projectionCache: false,
    autoResumeMarker: false,
    workspaceArchiveCleared: false,
    workspacePinCleared: false,
    workspaceDetached: false,
  }

  // 1. Stored projection checkpoint (`<storages>/session_projcache/sessions/<id>.json`).
  //    Deleted through the service's own KvTable so the domain's write chain
  //    stays serialized; the whole session is already cold, so nothing can
  //    rewrite the record afterwards.
  try {
    const cache = serviceOf(ctx, 'sessionProjectionCache')
    const table = cache && cache.table
    if (table && typeof table.delete === 'function') {
      await table.delete(sessionId)
      result.projectionCache = true
    } else {
      warnings.push('projection cache service unavailable; a stale checkpoint may remain')
    }
  } catch (error) {
    warnings.push(`projection cache was not cleared: ${messageOf(error)}`)
  }

  // 2. Workspace registry references (archived/pinned ids). Both calls are
  //    public, idempotent, and safe for unknown sessions. The workspace's own
  //    `sessionIds` membership is filtered by the header index at read time;
  //    this Host version exposes no public API to prune that durable array.
  try {
    const registry = serviceOf(ctx, 'workspaceRegistry')
    if (registry) {
      if (typeof registry.unarchiveSession === 'function') {
        try {
          await registry.unarchiveSession(sessionId)
          result.workspaceArchiveCleared = true
        } catch (error) {
          warnings.push(`workspace archive reference was not cleared: ${messageOf(error)}`)
        }
      }
      if (typeof registry.unpinSession === 'function') {
        try {
          await registry.unpinSession(sessionId)
          result.workspacePinCleared = true
        } catch (error) {
          warnings.push(`workspace pin reference was not cleared: ${messageOf(error)}`)
        }
      }
      // Remove the id from each workspace's durable `sessionIds` membership.
      // `detachSession` is the entity's public, idempotent, race-free
      // mutation: workspaces that do not list the id are a no-op.
      if (typeof registry.list === 'function') {
        let workspaces = []
        try {
          workspaces = await registry.list()
        } catch (error) {
          warnings.push(`workspaces could not be listed for membership cleanup: ${messageOf(error)}`)
        }
        if (Array.isArray(workspaces)) {
          for (const workspace of workspaces) {
            if (!workspace || typeof workspace.detachSession !== 'function') continue
            try {
              await workspace.detachSession(sessionId)
              result.workspaceDetached = true
            } catch (error) {
              warnings.push(`workspace membership reference was not cleared: ${messageOf(error)}`)
            }
          }
        }
      }
    } else {
      warnings.push('workspace registry service unavailable; archived/pinned references were not cleared')
    }
  } catch (error) {
    warnings.push(`workspace registry cleanup failed: ${messageOf(error)}`)
  }

  // 3. Auto-resume marker (`<storages>/session_auto_resume.json`, `running`
  //    table). The service exposes no public per-session removal and no event
  //    fires for a durable offline deletion, so use its own `forget` (which
  //    deletes the item and queues the marker delete through the service's
  //    serialized storage writer), then let its view refresh if available.
  try {
    const auto = serviceOf(ctx, 'sessionAutoResume')
    if (auto && typeof auto.forget === 'function') {
      auto.forget(sessionId)
      result.autoResumeMarker = true
      if (typeof auto.publish === 'function') {
        try {
          auto.publish()
        } catch {
          // view refresh is cosmetic
        }
      }
      const writes = auto.writes
      if (writes && typeof writes.then === 'function') {
        await Promise.race([writes.catch(() => undefined), delay(1000)])
      }
    } else {
      warnings.push('auto-resume service unavailable; a resume marker may remain')
    }
  } catch (error) {
    warnings.push(`auto-resume marker was not cleared: ${messageOf(error)}`)
  }

  return result
}

async function deleteSession(ctx, sessionId, currentSessionId) {
  if (sessionId === currentSessionId) {
    throw new DeleteError('FORBIDDEN', 'The session currently in use cannot be deleted.')
  }

  const persistence = serviceOf(ctx, 'sessionPersistence')
  const sessions = serviceOf(ctx, 'sessions')
  const agents = serviceOf(ctx, 'agents')
  if (
    !persistence
    || typeof persistence.stat !== 'function'
    || typeof persistence.list !== 'function'
    || !sessions
    || typeof sessions.get !== 'function'
    || !agents
    || typeof agents.get !== 'function'
  ) {
    throw new DeleteError('UNAVAILABLE', 'Session management services are not available in this Host.')
  }

  // --- Close an idle, non-current Session this Host resumed earlier --------
  // DSH keeps a resumed Agent alive for the Host's lifetime (the controller
  // discards the lifecycle handle). Never touch a running Agent, a current
  // Session (checked above), or a Session with live children. For an idle
  // non-current Agent, dispose the exact AgentHandle captured at the public
  // AgentRegistry boundary: its owning lifecycle drains and removes it.
  for (const live of safeList(sessions, 'sessions')) {
    if (!live || typeof live !== 'object') continue
    const header = live.header
    if (header && header.parentSession === sessionId) {
      throw new DeleteError('IN_USE', 'The session has live child sessions; delete them first.')
    }
  }
  for (const agent of safeList(agents, 'agents')) {
    if (!agent || typeof agent !== 'object') continue
    const liveSession = agent.session
    const liveId = liveSession && liveSession.id !== undefined ? liveSession.id : agent.id
    if (agent.id === sessionId || liveId === sessionId) {
      // The target itself is handled below after its own status is checked.
      continue
    }
    const parent = liveSession && liveSession.header ? liveSession.header.parentSession : undefined
    if (parent === sessionId) {
      throw new DeleteError('IN_USE', 'The session has live child sessions; delete them first.')
    }
  }
  const liveSession = safeGet(sessions, sessionId)
  const liveAgent = safeGet(agents, sessionId)
  if (liveSession !== undefined || liveAgent !== undefined) {
    if (liveSession === undefined || liveAgent === undefined) {
      throw new DeleteError('UNAVAILABLE', 'The session is only partly attached to the running Host and cannot be closed safely. Restart DSH to release it.')
    }
    let status
    try {
      status = liveAgent.status
    } catch {
      status = undefined
    }
    if (status !== 'idle') {
      throw new DeleteError('IN_USE', 'The session is still running. Stop it and wait for it to become idle before deleting it.')
    }
    const handle = liveHandlesForHost.get(sessionId)
    if (!handle || handle.agent !== liveAgent || typeof handle.dispose !== 'function') {
      throw new DeleteError('UNAVAILABLE', '此会话是在插件能够接管生命周期之前打开的，当前运行中的 DSH 无法安全释放它。请先重启 DSH，然后在重新打开此会话之前删除。 / This session was opened before the plugin could manage its lifecycle. Restart DSH, then delete it before reopening it.')
    }
    await closeIdleAgent(handle)
    try {
      if (liveHandlesForHost.get(sessionId) === handle) liveHandlesForHost.delete(sessionId)
    } catch {
      // best-effort bookkeeping
    }
    if (safeGet(agents, sessionId) !== undefined || safeGet(sessions, sessionId) !== undefined) {
      throw new DeleteError('UNAVAILABLE', 'The open session could not be released by the running Host; nothing was deleted.')
    }
    log(ctx, 'info', `dsh-session-delete: closed idle session ${sessionId} before deletion`)
  }

  // --- Refuse when stored child sessions still point at this session -------
  let snapshots
  try {
    snapshots = await persistence.list()
  } catch (error) {
    throw new DeleteError('UNAVAILABLE', 'The Host could not enumerate stored sessions.', { cause: error })
  }
  if (!Array.isArray(snapshots)) snapshots = []
  for (const entry of snapshots) {
    const header = entry && entry.header
    if (header && header.parentSession === sessionId) {
      throw new DeleteError('IN_USE', 'The session has child sessions that reference it; delete them first.')
    }
  }

  // --- Resolve the target from the Host's own metadata ---------------------
  let snapshot
  try {
    snapshot = await persistence.stat(sessionId)
  } catch (error) {
    throw new DeleteError('INTERNAL', 'Failed to read the session metadata.', { cause: error })
  }
  if (!snapshot || !snapshot.header) {
    throw new DeleteError('NOT_FOUND', 'Session not found.')
  }
  if (snapshot.header.id !== sessionId) {
    throw new DeleteError('INTERNAL', 'Session metadata mismatch; refusing to delete.')
  }
  const location = snapshot.location
  if (!location || typeof location.path !== 'string' || location.path.length === 0) {
    throw new DeleteError('NOT_FOUND', 'The session has no stored log to delete.')
  }
  if (location.kind !== undefined && location.kind !== 'jsonl') {
    throw new DeleteError('UNAVAILABLE', 'Unsupported session storage backend; refusing to delete.')
  }

  let target
  try {
    target = await resolveSessionDirectory(persistence, sessionId, location.path)
  } catch (error) {
    if (error instanceof DeleteError) throw error
    throw new DeleteError('INTERNAL', 'The session directory could not be validated.', { cause: error })
  }

  // --- Hold the store's cross-process write lease while removing the dir ----
  let lease
  let leaseHeld = false
  if (target.exists && typeof persistence.acquireWriteLease === 'function') {
    try {
      lease = await persistence.acquireWriteLease(snapshot.header)
      leaseHeld = true
    } catch (error) {
      if (isAlreadyOwnedError(error)) {
        throw new DeleteError('IN_USE', 'The session is open in another Host process; it cannot be deleted while in use.')
      }
      throw new DeleteError('INTERNAL', 'Could not lock the session for deletion.', { cause: error })
    }
  }

  let logDirectoryRemoved = false
  try {
    if (target.exists) {
      const parent = path.dirname(target.dir)
      const tomb = path.join(parent, `.${path.basename(target.dir)}.deleting-${randomBytes(6).toString('hex')}`)
      let renamed = false
      try {
        await fsp.rename(target.dir, tomb)
        renamed = true
      } catch (error) {
        if (error && error.code === 'ENOENT') {
          renamed = false // vanished concurrently; nothing left to remove
        } else if (isLockedError(error)) {
          throw new DeleteError('IN_USE', 'The session directory is locked by another process; it cannot be deleted while in use.')
        } else {
          throw error
        }
      }
      if (renamed) {
        await fsp.rm(tomb, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
        logDirectoryRemoved = true
      }
    }
  } catch (error) {
    if (error instanceof DeleteError) throw error
    throw new DeleteError('INTERNAL', 'Failed to remove the session log directory.', { cause: error })
  } finally {
    if (lease) {
      try {
        await lease.release()
      } catch {
        // releasing the kernel lock is idempotent and best-effort
      }
    }
  }

  // --- Best-effort cleanup of the derived references ------------------------
  const warnings = []
  const cleaned = await cleanupArtifacts(ctx, sessionId, warnings)

  return {
    deleted: {
      logDirectory: logDirectoryRemoved || !target.exists,
      writeLease: leaseHeld ? 'held-during-delete' : 'unavailable',
      ...cleaned,
    },
    warnings,
  }
}

/* ------------------------------------------------------------------------- */
/* HTTP handler                                                              */
/* ------------------------------------------------------------------------- */

function createDeleteHandler(ctx, shared) {
  return async function handleDelete(req, res) {
    try {
      if (req.method !== 'POST') {
        try {
          res.setHeader('allow', 'POST')
        } catch {
          // ignore
        }
        throw new DeleteError('BAD_REQUEST', 'Method not allowed; use POST.', { status: 405 })
      }
      const rejection = guardRequest(req, shared)
      if (rejection !== null) {
        throw new DeleteError('FORBIDDEN', `Request rejected (${rejection.reason}).`, { status: rejection.status })
      }
      if (!isJsonContentType(req.headers ? req.headers['content-type'] : undefined)) {
        throw new DeleteError('BAD_REQUEST', 'Content-Type must be application/json.', { status: 415 })
      }
      const body = await readBody(req, shared.maxBodyBytes)
      if (!body.ok) {
        if (body.tooLarge) throw new DeleteError('BAD_REQUEST', 'Request body is too large.', { status: 413 })
        throw new DeleteError('BAD_REQUEST', 'Request body could not be read.')
      }
      const { sessionId, currentSessionId } = parsePayload(body.text)
      const result = await deleteSession(ctx, sessionId, currentSessionId)
      log(ctx, 'info', `dsh-session-delete: removed session ${sessionId}`)
      sendJson(res, 200, { ok: true, sessionId, deleted: result.deleted, warnings: result.warnings })
    } catch (error) {
      if (error instanceof DeleteError) {
        if (error.status >= 500) log(ctx, 'warn', `dsh-session-delete: ${error.code}: ${error.message}`, error.cause)
        sendJson(res, error.status, { ok: false, code: error.code, message: error.message })
        return
      }
      log(ctx, 'warn', `dsh-session-delete: unexpected failure: ${messageOf(error)}`, error)
      sendJson(res, 500, { ok: false, code: 'INTERNAL', message: 'Unexpected error while deleting the session.' })
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Plugin entry                                                              */
/* ------------------------------------------------------------------------- */

export function apply(ctx) {
  const shared = {
    bindHost: undefined,
    maxBodyBytes: MAX_BODY_BYTES,
    getConnection: () => serviceOf(ctx, 'connection'),
  }

  const restoreCapture = captureAgentHandles(ctx, liveHandlesForHost)
  ctx.effect(() => restoreCapture, 'dsh-session-delete: AgentHandle capture')
  ctx.on('agent/disposed', ({ agent }) => {
    try {
      const handle = agent && liveHandlesForHost.get(agent.id)
      if (handle && handle.agent === agent) liveHandlesForHost.delete(agent.id)
    } catch {
      // best-effort bookkeeping
    }
  }, { global: true })

  ctx.inject(['webServer'], (webCtx) => {
    try {
      const server = webCtx.webServer
      const host = server && (server.host !== undefined ? server.host : server.config && server.config.host)
      if (typeof host === 'string' && host.length > 0 && host !== '0.0.0.0' && host !== '::') {
        shared.bindHost = host
      }
    } catch {
      // no bind host exposed: the loopback-only gate still applies
    }
    webCtx.effect(
      () => webCtx.webServer.register({ kind: 'exact', path: ROUTE, handler: createDeleteHandler(ctx, shared) }),
      'dsh-session-delete: session delete route',
    )
  })
}

/*
 * KNOWN LIMITATIONS (DSH 0.3.0-rc.4)
 * - No Host API or event exists for durable session deletion. The plugin
 *   removes verified on-disk artifacts itself. For an idle, non-current Agent
 *   it captures the public AgentHandle at the AgentRegistry boundary and calls
 *   dispose(), letting the owning AgentLoop drain and detach it cleanly.
 *   Running Agents are refused, never force-stopped. Agents already live before
 *   the plugin began observing require one DSH restart.
 * - Workspace membership is cleared through each entity's public
 *   `detachSession(id)`; archive and pin ids through the registry's
 *   `unarchiveSession(id)` / `unpinSession(id)`.
 * - The session-query SQLite index is a derived cache; its reconcile removes
 *   rows whose stored log vanished (the client may need a session-list
 *   refresh / reload to drop the deleted row).
 * - The auto-resume marker cleanup relies on the service's runtime `forget`
 *   method (TypeScript `private`, no public alternative); it is feature
 *   detected and best-effort.
 * - Attachments, exports, backups and workspace files are not touched.
 */
