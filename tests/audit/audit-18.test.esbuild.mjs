import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const hookSource = new URL('../../src/features/auth/hooks/useAuthSession.ts', import.meta.url);

function mountHook(supabase, signOutSpark, recordedSessions) {
  const slots = [];
  const effects = [];
  let cursor = 0;
  const sameDeps = (previous, next) => previous.length === next.length
    && previous.every((value, index) => Object.is(value, next[index]));
  const react = {
    useState(initial) {
      const slot = slots[cursor++] ??= { value: initial };
      return [slot.value, value => { slot.value = value; }];
    },
    useRef(initial) {
      return slots[cursor++] ??= { current: initial };
    },
    useCallback(callback, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !sameDeps(previous.deps, deps)) slots[index] = { callback, deps };
      return slots[index].callback;
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !sameDeps(previous.deps, deps)) {
        const slot = { deps, cleanup: previous?.cleanup };
        slots[index] = slot;
        effects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect();
        });
      }
    },
  };
  const mocks = new Map([
    ['react', react],
    ['../../../lib/supabase', { supabase, signOutSpark }],
    ['../services/clientHints', { collectClientHints: async () => ({}) }],
    ['../services/sessionEventContext', {
      createSessionContextRecorder: () => state => {
        recordedSessions.push(state.session_id);
      },
    }],
  ]);
  const { code: outputText } = transformSync(readFileSync(hookSource, 'utf8'), {loader: 'ts',format: 'cjs',target: 'es2022'});
  const exports = {};
  const module = { exports };
  runInNewContext(outputText, {
    exports, module,
    require(id) {
      assert.ok(mocks.has(id), `Unexpected hook import: ${id}`);
      return mocks.get(id);
    },
  }, { filename: 'useAuthSession.js', timeout: 500 });
  assert.equal(typeof module.exports.useAuthSession, 'function');

  return {
    render() {
      cursor = 0;
      const state = module.exports.useAuthSession();
      for (const effect of effects.splice(0)) effect();
      return state;
    },
    cleanup() {
      for (const slot of slots) slot.cleanup?.();
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return { promise, resolve };
}

async function until(predicate, description) {
  for (let turn = 0; turn < 32; turn++) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.fail(`Microtask limit reached waiting for ${description}`);
}

async function completed(work, description) {
  let settled = false;
  let rejection;
  const observed = work.then(
    () => { settled = true; },
    error => { settled = true; rejection = { error }; },
  );
  await until(() => settled, description);
  await observed;
  if (rejection) throw rejection.error;
}

function snapshot({ refreshAccessState, ...state }) {
  return state;
}

const invalidBootstrap = { data: null, error: { code: '401', message: 'Invalid session' } };
const newerBootstrap = {
  data: {
    has_session: true,
    access_level: 'FULL',
    reason_code: 'AUTHORIZED',
    next_step: null,
    user_id: 'new-user',
    session_id: 'new-session',
    account_status: 'active',
    profile_completion_status: 'complete',
    mfa_required: true,
    has_verified_totp: true,
    current_aal: 'aal2',
    is_admin: true,
    permissions: { meetings: true },
  },
  error: null,
};

const invalidState = {
  loading: false,
  hasSession: false,
  isFullyAuthorized: false,
  isAuthenticated: false,
  accessLevel: 'BLOCKED',
  reasonCode: 'SESSION_INVALID',
  nextStep: 'login',
  currentUserId: null,
  sessionId: null,
  accountStatus: null,
  profileCompletionStatus: null,
  mfaRequired: false,
  hasVerifiedTotp: false,
  currentAal: null,
  isAdmin: false,
  isSecurityAdmin: false,
  userPermissions: undefined,
};

const newerState = {
  loading: false,
  hasSession: true,
  isFullyAuthorized: true,
  isAuthenticated: true,
  accessLevel: 'FULL',
  reasonCode: 'AUTHORIZED',
  nextStep: null,
  currentUserId: 'new-user',
  sessionId: 'new-session',
  accountStatus: 'active',
  profileCompletionStatus: 'complete',
  mfaRequired: true,
  hasVerifiedTotp: true,
  currentAal: 'aal2',
  isAdmin: true,
  isSecurityAdmin: false,
  userPermissions: { meetings: true },
};

// The hook no longer owns storage mutation; signOutSpark owns bounded revoke,
// local cleanup and document replacement. These tests verify the hook's own
// state and generation boundary. Storage/SDK behavior is tested separately by
// sessionBoundary.test.ts and sessionLogoutScope.test.ts; neither is a native
// browser or Auth service acceptance test.
function fixture(bootstrapResults, initialSession = { user: { id: 'old-user' } }) {
  const logoutGates = [];
  const logoutScopes = [];
  const rpcCalls = [];
  const recordedSessions = [];
  let session = initialSession;
  let subscriptions = 0;
  let sessionReads = 0;
  const supabase = {
    auth: {
      async getSession() {
        sessionReads++;
        return { data: { session } };
      },
      onAuthStateChange() {
        subscriptions++;
        return { data: { subscription: { unsubscribe() { subscriptions--; } } } };
      },
    },
    async rpc(name) {
      const result = bootstrapResults[rpcCalls.length];
      rpcCalls.push(name);
      assert.equal(name, 'get_my_app_bootstrap_v1');
      assert.ok(result, 'Unexpected bootstrap call');
      return await result;
    },
    from(table) {
      assert.equal(table, 'profiles');
      return {
        select(columns) {
          assert.equal(columns, 'is_security_admin, account_status');
          return {
            eq(key, value) {
              assert.equal(key, 'user_id');
              assert.equal(value, 'new-user');
              return { async maybeSingle() { return { data: { is_security_admin: false, account_status: 'ACTIVE' } }; } };
            },
          };
        },
      };
    },
  };
  const signOutSpark = scope => {
    logoutScopes.push(scope);
    const gate = deferred();
    logoutGates.push(gate);
    return gate.promise;
  };
  const hook = mountHook(supabase, signOutSpark, recordedSessions);
  return {
    hook, logoutScopes, logoutGates, rpcCalls, recordedSessions,
    oldAccount() { session = { user: { id: 'old-user' } }; },
    switchAccount() { session = { user: { id: 'new-user' } }; },
    get subscriptions() { return subscriptions; },
    get sessionReads() { return sessionReads; },
    cleanup() { for (const gate of logoutGates) gate.resolve(false); hook.cleanup(); },
  };
}

test('invalid bootstrap delegates local logout and fails closed even when server revoke is unconfirmed', { timeout: 3000 }, async () => {
  const f = fixture([invalidBootstrap]);
  try {
    assert.equal(f.hook.render().loading, true);
    await until(() => f.logoutScopes.length === 1, 'local logout delegate');
    assert.deepEqual(f.logoutScopes, ['local']);
    assert.equal(f.hook.render().isFullyAuthorized, false);
    f.logoutGates[0].resolve(false);
    await until(() => !f.hook.render().loading, 'invalid session to fail closed');
    assert.deepEqual(snapshot(f.hook.render()), invalidState);
    assert.deepEqual(f.recordedSessions, []);
    assert.deepEqual(f.rpcCalls, ['get_my_app_bootstrap_v1']);
  } finally { f.cleanup(); }
});

test('a stale invalid bootstrap preserves the newer account state after local logout resolves', { timeout: 3000 }, async () => {
  const f = fixture([invalidBootstrap, newerBootstrap], null);
  try {
    f.hook.render();
    await until(() => !f.hook.render().loading, 'initial no-session bootstrap');
    f.oldAccount();
    const stale = f.hook.render().refreshAccessState();
    await until(() => f.logoutScopes.length === 1, 'stale local logout delegate');
    assert.equal(f.hook.render().isFullyAuthorized, false);
    f.switchAccount();
    await completed(f.hook.render().refreshAccessState(), 'new account refresh');
    assert.deepEqual(snapshot(f.hook.render()), newerState);
    assert.deepEqual(f.recordedSessions, ['new-session']);
    f.logoutGates[0].resolve(true);
    await completed(stale, 'stale local logout continuation');
    // No storage behavior is mocked as a PASS.
    assert.equal(f.sessionReads, 3);
    assert.equal(f.subscriptions, 1);
    assert.deepEqual(f.logoutScopes, ['local']);
    assert.deepEqual(f.rpcCalls, Array(2).fill('get_my_app_bootstrap_v1'));
    assert.deepEqual(snapshot(f.hook.render()), newerState);
  } finally { f.cleanup(); }
});

test('a delayed invalid bootstrap from a previous generation cannot start logout of a newer account', { timeout: 3000 }, async () => {
  const old = deferred();
  const f = fixture([old.promise, newerBootstrap], null);
  try {
    f.hook.render();
    await until(() => !f.hook.render().loading, 'initial no-session bootstrap');
    f.oldAccount();
    const stale = f.hook.render().refreshAccessState();
    await until(() => f.rpcCalls.length === 1, 'old bootstrap request');
    f.switchAccount();
    await completed(f.hook.render().refreshAccessState(), 'new account refresh');
    assert.deepEqual(snapshot(f.hook.render()), newerState);
    old.resolve(invalidBootstrap);
    await completed(stale, 'delayed stale bootstrap continuation');
    assert.deepEqual(f.logoutScopes, []);
    assert.deepEqual(f.recordedSessions, ['new-session']);
    assert.deepEqual(snapshot(f.hook.render()), newerState);
  } finally { old.resolve(invalidBootstrap); f.cleanup(); }
});
