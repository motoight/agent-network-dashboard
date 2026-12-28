import { test, expect, mock, afterEach } from 'bun:test';

let login = 'utok_operator';
mock.module('../app/lib/dashboard-auth.ts', () => ({
  requireDashboardAuth: async () => null,
  getV3UserToken: async () => login,
}));
mock.module('../app/lib/hub.ts', () => ({ HUB_URL: 'https://hub.invalid' }));
const { POST } = await import('../app/api/hub/call/route.ts');
const real = globalThis.fetch;
const target = { node:'n_a', alias:'Foreman', sender:'Pat', request:'dreq_'+'1'.repeat(32) };
const command = { ...target, op:'send', text:'Review plan', confirm:true };
const receipt = { ...target, op:'receipt', task:'job1' };
const control = { ...receipt, op:'steer', confirm:true, thread:'thread1', turn:'turn1', text:'Only A',
  controlRequest:'dreq_'+'2'.repeat(32) };
const to = { network_id:'net_a',alias:target.alias,to_node_id:target.node };
const send = (input,network='net_a') => POST(new Request('https://dashboard.invalid/api/hub/call?network_id='+network, {
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),
}));
const meta = { auth_origin:'user', voice_call:true, voice_target_id:target.node, client_request_id:target.request };
const row = { network_id:'net_a',to_node_id:target.node,to_name:target.alias,task_id:receipt.task,from_name:target.sender,
  status:'running',thread_id:'th',turn_id:'tu',meta_json:JSON.stringify(meta) };
const read = patch => [{ok:true,tasks:[{...row,...patch}]},200];
function serve(...responses) {
  const calls = [];
  globalThis.fetch = async (url,init) => {
    calls.push({url,auth:init.headers.Authorization,body:init.body && JSON.parse(init.body)});
    const [data, status] = responses.shift();
    return Response.json(data,{status});
  };
  return calls;
}
afterEach(() => { globalThis.fetch = real; login = 'utok_operator'; });

test('no delegated identities, ambiguous targets, silent, malformed or overly long dispatches', async()=>{
  const calls = serve();
  for(const patch of [{confirm:false},{alias:''},{request:'bad'},{text:' '},{text:'a'.repeat(4001)},{network_id:'net_b'}]){
    expect((await send({...command,...patch})).status).toBe(400);
  }
  expect((await send(command,'all')).status).toBe(400);
  for(login of ['ntok_node','atok_service',null]) expect((await send(command)).status).toBe(403);
  expect(calls.length).toBe(0);
});

test('connect only discloses availability and sender, never provider config',async()=>{
  const me=[{user:{username:'Pat'}},200], cfg=[{voice_tasks_v1:true,source:'fixture'},200];
  const employees=[{sessions:[{network_id:'net_a',node_id:'n_a',alias:'Foreman',status:'idle'}]},200];
  const calls=serve(me,cfg,employees,me,cfg,employees,me,[{},200],employees);
  expect(await (await send({...target,op:'connect'})).json()).toEqual({sender:'Pat',offline:false});
  expect((await send({...target,op:'connect',node:'n_b'})).status).toBe(409);
  expect((await send({...target,op:'connect'})).status).toBe(501);
  expect(calls.every(c=>!c.body && !c.url.includes('credentials'))).toBe(true);
});

test('dispatch is bound to the selected employee and never falls back to another send',async()=>{
  const ok={ok:true,task_id:'job1',actual_to:to,voice_control_v1:true};
  const calls=serve([ok,200],[{...ok,idempotent_replay:true},200],
    [{...ok,ok:false,queued:true},202],[{...ok,actual_to:{...to,network_id:'other'}},200],[{},404]);
  const ack=await send({...command,force:true,attachments:['x'],meta:{override:true}});
  expect(await ack.json()).toEqual({task:'job1',control:true,queued:false});
  expect(calls[0]).toEqual({url:'https://hub.invalid/api/voice/tasks',auth:'Bearer utok_operator',body:{
    network_id:'net_a',alias:target.alias,from:'Pat',task:command.text,priority:'high',
    meta:{source:'dashboard-chat',voice_target_id:target.node,client_request_id:target.request},
  }});
  expect((await (await send(command)).json()).control).toBe(false);
  expect((await (await send(command)).json()).queued).toBe(true);
  expect((await send(command)).status).toBe(502);
  expect((await send(command)).status).toBe(404);
  expect(calls).toHaveLength(5);
});

test('receipt needs the exact voice delivery, active turn needs consumption, and speech skips sensitive summaries',async()=>{
  const bad=[{network_id:'net_b'},{to_node_id:'n_b'},{from_node_id:'other'},{from_name:'Other'},
    {task_id:'job2'},{meta_json:'{'},{meta_json:JSON.stringify({...meta,client_request_id:'other'})}];
  const calls=serve(...bad.map(read),read({}),read({consumed_at:'now'}),
    read({status:'replied',result:'[Foreman] Done.'}),read({status:'replied',result:'a'.repeat(150)+'验证码'}),
    read({status:'replied',result:'see https://example.invalid/'}));
  for(let i=0;i<bad.length;i++) expect((await send(receipt)).status).toBe(409);
  expect(await (await send(receipt)).json()).toEqual({status:'running',summary:''});
  expect((await (await send(receipt)).json()).turn).toBe('tu');
  expect(await (await send(receipt)).json()).toEqual({status:'replied',summary:'Done.'});
  for(let i=0;i<2;i++) expect((await (await send(receipt)).json()).summary).toBe('');
  expect(calls.every(c=>c.url.includes('task_id=job1&limit=1&skip_stats=1'))).toBe(true);
});

test('explicit control honors only a positive worker ack and never resends on missing or late ack',async()=>{
  const calls=serve([{ok:true,result:'applied'},200],[{result:'unknown'},202],[{result:'changed'},409],[{},404]);
  for(const patch of [{confirm:false},{turn:''},{text:'a'.repeat(1201)},{op:'interrupt'},{op:'other'}]){
    expect((await send({...control,...patch})).status).toBe(400);
  }
  expect(await (await send(control)).json()).toEqual({applied:true});
  expect((await send({...control,op:'interrupt',text:''})).status).toBe(502);
  expect((await send(control)).status).toBe(409);
  expect((await send(control)).status).toBe(404);
  expect(calls[0].body).toEqual({operation:'steer',network_id:'net_a',task_id:'job1',node_id:'n_a',thread_id:'thread1',
    turn_id:'turn1',text:'Only A',request_id:control.controlRequest});
  expect(calls.map(c=>c.url)).toEqual(Array(4).fill('https://hub.invalid/api/voice/control'));
});
