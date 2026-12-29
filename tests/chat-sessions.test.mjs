import { test, expect, mock, afterEach } from 'bun:test';
import { createHash } from 'node:crypto';
import { capacity, displaySlots, resolveRefs, inScope, queueReceipt } from '../app/lib/chat-sessions.ts';

let human = true;
mock.module('../app/lib/dashboard-auth.ts', () => ({
  requireDashboardAuth: async () => null, getV3UserToken: async () => human ? 'utok_fixture' : null,
}));
mock.module('../app/lib/hub.ts', () => ({ HUB_URL: 'https://example.invalid' }));
const { GET } = await import('../app/api/hub/nodes/[ref]/parallel/route.ts');
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; human = true; });
const live = { version:1, primary_slot:1, live_resize_max:8, enabled:true, max_slots:3, waiting:1,
  slots:[{ slot:7, phase:'verifying' },{ slot:1, phase:'running', task_ref:'0123456789abcdef', detail:'hidden' }] };
const ctx = { params: Promise.resolve({ref:'n_1'}) };
const read = (network='net') => GET(new Request('https://example.invalid/?alias=A&network_id='+network),ctx);

test('exact node, alias and human network, projection excludes raw config and task data', async () => {
  const calls = [];
  const data = {ok:true, node_id:'n_1', alias:'A', network_id:'net', flags:{a:'hidden'}, multi_session:live};
  globalThis.fetch = async (url, options) => { calls.push([url,options]); return Response.json(data); };
  human = false;
  expect((await read()).status).toBe(403);
  human = true;
  for (const id of ['all','net&network_id=other','net&alias=B']) expect((await read(id)).status).toBe(400);
  expect(calls.length).toBe(0);
  const res = await read();
  expect(res.headers.get('Cache-Control')).toContain('no-store');
  const body = await res.json();
  expect(JSON.stringify(body)).not.toContain('hidden');
  expect(body.capacity.slots[0].slot).toBe(1);
  expect(calls[0][0]).toBe('https://example.invalid/api/nodes/n_1/config?network_id=net');
  expect(calls[0][1].headers.Authorization).toBe('Bearer utok_fixture');
  for (const k of ['alias','node_id','network_id']) {
    const old = data[k]; data[k] = 'other';
    expect((await read()).status).toBe(409);
    data[k] = old;
  }
  delete data.multi_session;
  expect((await (await read()).json()).capacity).toBeNull();
});

test('retain non-contiguous draining workers and reject impossible or legacy snapshots', () => {
  expect(displaySlots(capacity(live))).toEqual([1,2,3,7]);
  for (const patch of [{primary_slot:2},{version:2},{waiting:1.1},{enabled:false},{max_slots:9},{blocked:'runtime'},
    {live_resize_max:undefined},{slots:[live.slots[0], live.slots[0]]},{slots:[{slot:1,phase:'idle'}]}]) {
    expect(capacity({...live,...patch})).toBeNull();
  }
  expect(capacity({...live,enabled:false,max_slots:1,slots:[],waiting:0}).enabled).toBe(false);
});

test('join by visible task reference, never by order or a recycled alias', async () => {
  const refs = await resolveRefs(['a','b']);
  expect(refs.get(createHash('sha256').update('b').digest('hex').slice(0,16))).toBe('b');
  expect(refs.get('0000000000000000')).toBeUndefined();
  const m = {task_id:'b',status:'running',network_id:'net',to_name:'A',to_node_id:'n_1'};
  expect(inScope(m,'net','A','n_1')).toBe(true);
  for (const patch of [{network_id:undefined},{to_node_id:'n_2'},{task_id:'tmp-1'},{status:'replied'}]) {
    expect(inScope({...m,...patch},'net','A','n_1')).toBe(false);
  }
});

test('only a current queue receipt without runtime evidence can explain waiting', () => {
  const queue = {version:1,phase:'waiting',queued_at:'2026-12-29T01:00:00Z', reported_at:'2026-12-29T01:01:00Z',
    deadline_at:'2026-12-29T01:03:00Z',waiting_ahead:1};
  const now = Date.parse('2026-12-29T01:02:00Z');
  const m = {status:'delivered',queue};
  expect(queueReceipt(m,now)?.ahead).toBe(1);
  expect(queueReceipt(m,now+60000)).toBeUndefined();
  for (const patch of [{stage:'tool'},{result:'ok'},{late:true},{turn_id:'id'},{runtime_submitted_at:'x'},
    {queue:{...queue,phase:'not_started'}},{queue:{...queue,reported_at:'bad'}}]) {
    expect(queueReceipt({...m,...patch},now)).toBeUndefined();
  }
});
