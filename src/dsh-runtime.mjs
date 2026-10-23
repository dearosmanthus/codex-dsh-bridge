import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

const STDERR_LIMIT = 8192;
const FRAME_LIMIT = 16 * 1024 * 1024;

function requiredString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a non-empty string`);
  return value;
}

function diagnostic(text) {
  return String(text)
    .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, '$1 [redacted]')
    .replace(/\bsk-[a-z0-9_-]+/gi, '[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization)\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi, '$1[redacted]')
    .replace(/([?&](?:token|key|api_key)=)[^\s&#"']+/gi, '$1[redacted]')
    .slice(-STDERR_LIMIT);
}

function within(promise, milliseconds, fallback) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

/** One private SDK process. The existing desktop application is never addressed. */
export class DshRuntime {
  constructor({ executable, entrypoint, home, patchFile, cwd, provider, model, permissionMode, maxTokens, onEvent } = {}) {
    this.options = { executable, entrypoint, home, patchFile, cwd, provider, model, permissionMode, maxTokens };
    for (const name of ['executable', 'entrypoint', 'home', 'patchFile', 'cwd']) {
      requiredString(this.options[name], name);
      if (!isAbsolute(this.options[name])) throw new TypeError(`${name} must be an absolute path`);
    }
    for (const name of ['provider', 'model', 'permissionMode']) requiredString(this.options[name], name);
    if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
      throw new TypeError('maxTokens must be a positive safe integer');
    }
    if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function');
    this.onEvent = onEvent;
    this.pending = new Map();
    this.nextId = 0;
    this.stdoutBuffer = '';
    this.rawStderrTail = '';
    this.closed = false;
    this.closing = false;
    this.exitInfo = undefined;
  }

  get stderrTail() { return diagnostic(this.rawStderrTail); }
  get pid() { return this.child?.pid; }

  error(message, cause) {
    const suffix = this.stderrTail ? `\nDSH stderr (tail):\n${this.stderrTail}` : '';
    return new Error(`${diagnostic(message)}${suffix}`, cause === undefined ? undefined : { cause });
  }

  startError(error) {
    const { executable, entrypoint } = this.options;
    if (error?.code === 'ENOENT') {
      return `Could not start DSH runtime: executable not found: ${executable}. Check config.executable and config.entrypoint, then run "doctor".`;
    }
    return `Could not start DSH runtime (executable: ${executable}, entrypoint: ${entrypoint})`;
  }

  initialize() {
    if (this.closing || this.closed) return Promise.reject(this.error('DSH runtime is closed'));
    this.initializing ??= this.start();
    return this.initializing;
  }

  async start() {
    const { executable, entrypoint, home, patchFile, cwd, provider, model, permissionMode, maxTokens } = this.options;
    // Compatibility seam: the shipped CLI's launcher parses --profile and
    // repeatable --patch before app arguments. Other DSH distributions may
    // expose a different launcher; that is not claimed as tested here.
    let child;
    try {
      child = spawn(executable, ['--expose-internals', entrypoint, '--profile', 'sdk', '--patch', patchFile], {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_PERMISSION_MODE: permissionMode },
      });
    } catch (error) {
      throw this.error(this.startError(error), error);
    }
    this.child = child;
    // No detached process or inherited stdin: parent termination closes this pipe.
    // The native sdk-app binds stdin EOF to the launcher's bounded shutdown.
    this.exited = new Promise((resolve) => {
      child.once('close', (code, signal) => {
        this.exitInfo = { code, signal };
        this.closed = true;
        this.failPending(this.error(`DSH runtime exited (code ${code}, signal ${signal ?? 'none'})`));
        resolve(this.exitInfo);
      });
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { this.rawStderrTail = (this.rawStderrTail + chunk).slice(-STDERR_LIMIT * 2); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.receive(chunk));
    child.on('error', (error) => this.failPending(this.error(this.startError(error), error)));
    child.stdin.on('error', (error) => this.failPending(this.error('DSH stdin failed', error)));
    try {
      return await this.request('initialize', {
        cwd, provider, model, ...(maxTokens === undefined ? {} : { maxTokens }),
      }, 120000);
    } catch (error) {
      await this.close();
      throw this.error(error.message, error);
    }
  }

  receive(chunk) {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf('\n');
      if (newline === -1) break;
      const line = this.stdoutBuffer.slice(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message;
      try {
        if (line.length > FRAME_LIMIT) throw new Error('frame too large');
        message = JSON.parse(line);
        if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') throw new Error('invalid frame');
      } catch {
        this.failPending(this.error('DSH stdout contained an invalid JSON-RPC frame'));
        void this.close().catch(() => {});
        return;
      }
      if (typeof message.method === 'string' && message.id === undefined) {
        try {
          Promise.resolve(this.onEvent?.({ method: message.method, params: message.params })).catch((error) => {
            this.failPending(this.error('DSH event observer failed', error));
            void this.close().catch(() => {});
          });
        } catch (error) {
          this.failPending(this.error('DSH event observer failed', error));
          void this.close().catch(() => {});
        }
      } else if (message.id !== undefined && typeof message.method === 'string') {
        // Current SDK does not issue requests, but keep unexpected requests bounded.
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Client method not supported' } })}\n`);
      } else if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (pending === undefined) continue;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(this.error(`DSH ${pending.method} failed (${message.error.code}): ${message.error.message}`));
        else pending.resolve(message.result);
      }
    }
    if (this.stdoutBuffer.length > FRAME_LIMIT) {
      this.failPending(this.error('DSH stdout exceeded the JSON-RPC frame limit'));
      void this.close().catch(() => {});
    }
  }

  request(method, params, timeoutMs = 0) {
    if (!this.child || this.closed || this.child.stdin.destroyed) return Promise.reject(this.error('DSH runtime is not available'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const pending = { method, resolve, reject };
      if (timeoutMs > 0) pending.timer = setTimeout(() => {
        this.pending.delete(id);
        reject(this.error(`DSH ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, pending);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`, (error) => {
        if (!error || !this.pending.delete(id)) return;
        clearTimeout(pending.timer);
        reject(this.error(`Could not write DSH ${method}`, error));
      });
    });
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async prompt(sessionId, text) {
    requiredString(sessionId, 'sessionId');
    requiredString(text, 'text');
    await this.initialize();
    if (this.closing) throw this.error('DSH runtime is closing');
    return this.request('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] }, 60000);
  }

  async wait(sessionId) {
    requiredString(sessionId, 'sessionId');
    await this.initialize();
    if (this.closing) throw this.error('DSH runtime is closing');
    return this.request('session/wait', { sessionId });
  }

  close() {
    this.closing = true;
    this.closePromise ??= this.stop();
    return this.closePromise;
  }

  async stop() {
    if (!this.child || this.closed) { this.closed = true; return this.exitInfo; }
    // Only this owned SDK process can receive shutdown or kill.
    await this.request('shutdown', undefined, 8000).catch(() => {});
    this.child.stdin.end();
    let exit = await within(this.exited, 3000, undefined);
    if (exit === undefined) {
      this.child.kill();
      exit = await within(this.exited, 3000, undefined);
    }
    if (exit === undefined) {
      this.child.kill('SIGKILL');
      exit = await within(this.exited, 3000, undefined);
    }
    if (exit === undefined) throw this.error('Owned DSH runtime did not exit after shutdown and kill');
    return exit;
  }
}
