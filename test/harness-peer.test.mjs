import assert from 'node:assert/strict';
import test from 'node:test';

import { createHarnessCommandExecutor } from '../plugin-src/host/harness-command-executor.mjs';
import { harnessConnection } from '../plugin-src/host/harness-connection.mjs';
import { modernHarnessApi } from '../plugin-src/host/modern-harness-api.mjs';
import { HarnessClient } from '../src/channels/shared/harness-client.mjs';

function asyncValues(...values) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* values;
    },
  };
}

function createPeerFixture() {
  let disposed = 0;
  const options = [];
  const peer = {
    id: 'peer-1',
    principal: { kind: 'owner' },
    interactions: 'none',
    signal: new AbortController().signal,
    dispose: async () => { disposed += 1; },
  };
  return {
    peer,
    options,
    createPeer(value) {
      options.push(value);
      return peer;
    },
    disposed: () => disposed,
  };
}

function fakeContext(gateway, createPeer) {
  const cleanups = [];
  const ctx = {
    root: {},
    typertGateway: gateway,
    connection: createPeer === undefined ? undefined : { createPeer },
    effect(setup) {
      const dispose = setup();
      if (typeof dispose === 'function') cleanups.push(dispose);
      return () => {};
    },
  };
  return {
    ctx,
    dispose() {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}

test('modern adapter shares one owner peer for every gateway invoke and stream', async () => {
  const fixture = createPeerFixture();
  const calls = [];
  const gateway = {
    async invoke(request) {
      calls.push(request);
      if (request.namespace === 'session' && request.method === 'list') {
        return { items: [] };
      }
      throw new Error(`unexpected invoke ${request.namespace}/${request.method}`);
    },
    async stream(request) {
      calls.push(request);
      if (request.namespace === 'workspace' && request.method === 'follow') {
        return asyncValues({
          type: 'baseline',
          value: { items: [], archivedSessionIds: [] },
        });
      }
      throw new Error(`unexpected stream ${request.namespace}/${request.method}`);
    },
  };
  const { ctx, dispose } = fakeContext(gateway, fixture.createPeer);

  const first = harnessConnection(ctx);
  const second = harnessConnection(ctx);
  assert.equal(first.apiProxy, second.apiProxy);
  assert.equal(first.interactionScope, ctx.root);

  const listed = await first.apiProxy.sessions.list({ rpcId: 'list', payload: {} });
  assert.equal(listed.result.ok, true);
  const workspace = await first.apiProxy.workspace.list({ rpcId: 'workspace', payload: {} });
  assert.equal(workspace.result.ok, true);
  assert.equal(workspace.result.value.items.length, 0);

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.peer, fixture.peer);
  }
  assert.equal(fixture.options.length, 1);
  assert.deepEqual(fixture.options[0], {
    principal: { kind: 'owner' },
    interactions: 'none',
  });

  dispose();
  assert.equal(fixture.disposed(), 1);
});

test('HarnessClient session.history succeeds when the gateway dereferences request.peer.signal', async () => {
  const fixture = createPeerFixture();
  const gateway = {
    async invoke(request) {
      assert.ok(request.peer, 'invoke requires a peer');
      assert.equal(request.peer.signal.aborted, false);
      return { items: [] };
    },
    async stream(request) {
      // Mirror the 0.2.2 Typert gateway methodSignal() default-path access.
      assert.equal(request.peer.signal.aborted, false);
      if (request.namespace === 'workspace' && request.method === 'follow') {
        return asyncValues({
          type: 'baseline',
          value: { items: [], archivedSessionIds: [] },
        });
      }
      if (request.namespace === 'session' && request.method === 'follow') {
        return asyncValues({
          type: 'snapshot',
          cursor: 7,
          records: [],
          hasMore: false,
        });
      }
      throw new Error(`unexpected stream ${request.namespace}/${request.method}`);
    },
  };
  const { ctx, dispose } = fakeContext(gateway, fixture.createPeer);
  const apiProxy = modernHarnessApi(ctx);
  const client = new HarnessClient({
    apiProxy,
    interactionScope: ctx.root,
    workspace: '/workspace',
  });

  const history = await client.rpc('session.history', {
    sessionId: 'session-1',
    maxMessages: 5,
  });
  assert.deepEqual(history, { events: [], hasMore: false });
  dispose();
});

test('command executor passes the shared owner peer to the Typert command gateway', async () => {
  const fixture = createPeerFixture();
  const requests = [];
  const gateway = {
    async invoke(request) {
      requests.push(request);
      return { ok: true };
    },
  };
  const { ctx, dispose } = fakeContext(gateway, fixture.createPeer);
  const execute = createHarnessCommandExecutor(ctx);
  assert.equal(typeof execute, 'function');

  await execute('session-1', '/compact');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].namespace, 'commands');
  assert.equal(requests[0].method, 'execute');
  assert.equal(requests[0].peer, fixture.peer);
  assert.equal(fixture.options.length, 1);

  dispose();
  assert.equal(fixture.disposed(), 1);
});

test('modern adapter preserves DSH RemoteError identity through the legacy RPC envelope', async () => {
  const fixture = createPeerFixture();
  const gateway = {
    async invoke() {
      const error = new Error('missing');
      error.name = 'RemoteError';
      error.isDSHRemoteError = true;
      error.code = 'session-not-found';
      error.details = { sessionId: 'missing' };
      throw error;
    },
    async stream() { throw new Error('unused'); },
  };
  const { ctx } = fakeContext(gateway, fixture.createPeer);
  const api = modernHarnessApi(ctx);
  const response = await api.sessions.list({ rpcId: 'list', payload: {} });
  assert.deepEqual(response.result, {
    ok: false,
    error: {
      code: 'session-not-found',
      message: 'missing',
      details: { sessionId: 'missing' },
    },
  });
});
