import { test, expect, mock, afterEach } from 'bun:test';

let token = 'fixture';
mock.module('../app/lib/dashboard-auth.ts', () => ({
  requireDashboardAuth: async () => null,
  getV3UserToken: async () => token,
}));
mock.module('../app/lib/hub.ts', () => ({ HUB_URL: 'https://example.invalid' }));
const { POST, GET } = await import('../app/api/hub/tasks/[id]/tree/route.ts');
const real = globalThis.fetch;
const url = 'https://example.invalid/api/hub/tasks/root/tree?network_id=net_a';
const ctx = { params: Promise.resolve({ id:'root' }) };
const root = { task_id:'root', network_id:'net_a', depth:0, status:'running', to_node_id:'n1' };
const child = { ...root, depth:1, task_id:'child', parent_task_id:'root', status:'delivered', to_node_id:'n2' };
const tree = { ok:true, root, children:[child], summary:{ total:1, terminal:0, truncated:false } };
const recall = { confirm:true, action:'recall', id:'child', node:'n2' };
const post = input => POST(new Request(url,{ method:'POST', headers:{'Content-Type':'application/json'},
  body:JSON.stringify(input) }),ctx);
afterEach(() => { globalThis.fetch = real; token = 'fixture'; });
function serve(...responses) {
  const calls = [];
  globalThis.fetch = async (path,options) => {
    calls.push({path,options});
    return responses.shift();
  };
  return calls;
}
test('tree requires an authenticated session and explicit network even if a service token is available', async () => {
  const calls = serve();
  expect((await GET(new Request(url.replace('net_a','all')),ctx)).status).toBe(400);
  expect((await post({...recall,confirm:false})).status).toBe(400);
  token = null;
  expect((await post(recall)).status).toBe(403);
  expect(calls).toHaveLength(0);
});
test('tree reads use conditional requests and never retry a permission error unscoped', async () => {
  const calls = serve(new Response(null,{status:304}), new Response(null,{status:403}));
  expect((await GET(new Request(url,{headers:{'If-None-Match':'"v1"'}}),ctx)).status).toBe(304);
  expect(calls[0].options.headers['If-None-Match']).toBe('"v1"');
  expect((await post(recall)).status).toBe(403);
  expect(calls.map(c=>c.options.method)).toEqual(['GET','GET']);
});
test('a moved or started subtask is never recalled from an old confirmation', async () => {
  for(const change of [{to_node_id:'n3'},{started_at:'now'},{network_id:'other'}]){
    const calls = serve(Response.json({...tree,children:[{...child,...change}]}));
    expect((await post(recall)).ok).toBe(false);
    expect(calls.map(c=>c.options.method)).toEqual(['GET']);
  }
});
test('only validated child identifiers reach Hub and raw response fields are not forwarded', async () => {
  const calls = serve(Response.json(tree),Response.json({ok:true,recalled:true,task_id:'child',other:'not exposed'}));
  const result = await post({...recall, path:'/ignored'});
  expect(await result.json()).toEqual({ok:true,already:false});
  expect(calls.map(c=>new URL(c.path).pathname)).toEqual(['/api/tasks/root/tree','/api/tasks/child/recall']);
  expect(calls.every(c=>c.options.headers.Authorization==='Bearer fixture' && c.options.redirect==='error')).toBe(true);
  expect(calls[1].options.body).toBe('{}');
});
