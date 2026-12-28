import { test, expect, mock, afterEach } from 'bun:test';

let token = 'utok_fixture';
mock.module('../app/lib/dashboard-auth.ts', () => ({
  requireDashboardAuth: async () => null, getV3UserToken: async () => token,
}));
mock.module('../app/lib/hub.ts', () => ({ HUB_URL: 'https://hub.invalid' }));
const { POST, GET, PUT } = await import('../app/api/hub/command/route.ts');
const real = globalThis.fetch;
const path = 'https://example.invalid/api/hub/command?network_id=net_a';
const draft = { text: ' Test scope ', client_request_id: 'dreq_' + '5'.repeat(32), scope: { team_id:'t1', project_id:'p' } };
const post = (body, headers) => POST(new Request(path, { method:'POST', headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify(body) }));
const set = id => PUT(new Request(path, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({default_commander_node_id:id}) }));
function serve(...replies) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([url,init.headers.Authorization,init.body && JSON.parse(init.body)]);
    const [data, status] = replies.shift();
    return Response.json(data, { status });
  };
  return calls;
}
afterEach(() => { globalThis.fetch = real; token = 'utok_fixture'; });

test('rejects delegated credentials, cross-site writes and mismatched scopes before forwarding', async () => {
  const calls = serve();
  for (const input of [{network_id:'net_b'},{scope:{team_id:'..'}},{text:' '},{client_request_id:'x'},{confirm_token:'x'}]) {
    expect((await post({...draft,...input})).status).toBe(400);
  }
  expect((await post(draft,{'Sec-Fetch-Site':'cross-site'})).status).toBe(400);
  expect((await GET(new Request(path+'&network_id=net_b'))).status).toBe(400);
  for (token of [null,'ntok_x','atok_x']) expect((await post(draft)).status).toBe(403);
  expect(calls).toHaveLength(0);
});

test('keeps the request id, forwards only intended fields and distinguishes queued from accepted', async () => {
  const calls = serve([{ok:false,queued:true,task_id:'a'},202],[{ok:true,task_id:'a'},200],[{ok:true},200],
    [{ok:true,task_id:'a'},202],[{error:'idempotency_conflict'},409]);
  const res = await post({...draft, actual_to:'x',source:'system',scope:{...draft.scope,evil:'y'}});
  expect(res.status).toBe(202);
  expect((await res.json()).queued).toBe(true);
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect((await (await post(draft)).json()).queued).toBe(false);
  expect(calls[0]).toEqual(['https://hub.invalid/api/command','Bearer utok_fixture',{...draft,network_id:'net_a',text:'Test scope'}]);
  expect(calls[1]).toEqual(calls[0]);
  expect((await post(draft)).status).toBe(502);
  expect((await post(draft)).status).toBe(502);
  expect((await (await post(draft)).json()).error).toBe('conflict');
});

test('both Hub reason formats require an explicit follow-up, malformed challenges never become success', async () => {
  const gate = {error:'confirmation_required',commander:{alias:'coordinator'},expires_at:new Date(Date.now()+500000).toISOString(),
    confirm_token:'cmdc_'+'3'.repeat(48),risk_reasons:[{category:'production_change',label:'not for rendering'},'npm_publish']};
  const calls = serve([gate,428],[{ok:true,task_id:'ok'},200],[{...gate,risk_reasons:[]},428],[{...gate,expires_at:'2000-01-01'},428]);
  const challenge = await post(draft);
  expect(calls).toHaveLength(1);
  expect(challenge.status).toBe(428);
  const data = await challenge.json();
  expect(data.risk_reasons).toEqual(['production_change','npm_publish']);
  expect(data.expires_at).toBeLessThanOrEqual(Date.now()+120000);
  expect((await post({...draft,confirm_token:data.confirm_token})).status).toBe(200);
  expect(calls[1][2]).toEqual({...calls[0][2],confirm_token:gate.confirm_token});
  expect((await post(draft)).status).toBe(502);
  expect((await post(draft)).status).toBe(502);
});

test('only set a missing default for a same-network administrator and never trigger a command', async () => {
  const owner = [{user:{},networks:[{network_id:'net_a',member_role:'owner'}]},200];
  const people = [{sessions:[{alias:'A',node_id:'a',network_id:'net_a'},{alias:'B',node_id:'b',network_id:'net_b'}]},200];
  const missing = [{ok:true,network_id:'net_a',default_commander_node_id:null},200];
  const assigned = [{ok:true,network_id:'net_a',default_commander_node_id:'a',commander:{node_id:'a',alias:'A'}},200];
  const calls = serve([{user:{},networks:[{network_id:'net_b',member_role:'owner'}]},200],
    owner,people,owner,people,assigned,owner,people,missing,assigned);
  expect((await set('a')).status).toBe(403);
  expect((await set('b')).status).toBe(400);
  expect((await set('a')).status).toBe(409);
  expect(await (await set('a')).json()).toEqual({commander:'A'});
  expect(calls.filter(([, , body])=>body)).toEqual([['https://hub.invalid/api/networks/net_a/commander',
    'Bearer utok_fixture',{default_commander_node_id:'a'}]]);
});

test('choices never include a different network or private project metadata', async () => {
  serve([{network_id:'net_b',ok:true,teams:[{id:'t',name:'no'}]},200],[{network_id:'net_a',ok:true,
    projects:[{id:'p',name:'here',doc:'private'},{id:'archived',name:'old',archived:true}]},200],[{},404]);
  expect((await GET(new Request(path+'&list=teams'))).status).toBe(502);
  expect(await (await GET(new Request(path+'&list=projects'))).json()).toEqual({items:[{id:'p',name:'here',lead:''}]});
  expect(await (await GET(new Request(path))).json()).toEqual({error:'legacy'});
});
