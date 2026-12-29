import { test, expect, mock, afterEach } from 'bun:test';
import { change, report, outcome } from '../app/lib/session-control.ts';

mock.module('../app/lib/dashboard-auth.ts', () => ({
  requireDashboardAuth:async () => null, getV3UserToken:async () => 'utok_fixture',
}));
const { POST } = await import('../app/api/hub/nodes/[ref]/parallel/route.ts');
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const raw = {version:1,primary_slot:1,max_slots:4,enabled:true,live_resize_max:8,slots:[{slot:4,phase:'running'}],
  waiting:1,can_manage:true,supervised:true};
const d = { ok:true,node_id:'n_1',alias:'A',network_id:'net',config_revision:3,config_update_capable:true,last_update:null,multi_session:raw };
const draft = {enabled:true,limit:8};
const hot = {confirm:true,revision:3,mode:'hot',...draft};
const post = body => POST(new Request('https://example.invalid/api/hub/nodes/n_1/parallel?network_id=net&alias=A',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
}),{ params:Promise.resolve({ref:'n_1'}) });
const ack = (status='applied', id='update') => ({status,terminal:!['pending','restarting'].includes(status),update_id:id});

test('a legacy or unsupervised pool cannot be resized while working; switching needs idle and restart', () => {
  const state = patch => report({...d,multi_session:{...raw,...patch}});
  expect(change(state({}),draft)).toEqual(hot);
  const disable = {enabled:false,limit:4};
  const small = {enabled:true,limit:2};
  for (const patch of [{can_manage:false},{supervised:false},{live_resize_max:undefined}]) {
    expect(change(state(patch),small)).toBeUndefined();
  }
  expect(change(state({}),disable)).toBeUndefined();
  const idle={slots:[],waiting:0,live_resize_max:undefined};
  expect(change(state(idle),small)?.mode).toBe('restart');
  expect(change(state(idle),draft)).toBeUndefined();
  expect(change(state(idle),disable)?.mode).toBe('restart');
  const off={...idle,enabled:false,max_slots:1};
  expect(change(state(off),small)?.mode).toBe('restart');
  expect(change(state({...off,blocked:'workspace'}),small)).toBeUndefined();
  expect(change(state({}),{...small,limit:4})).toBeUndefined();
});

test('a confirmation is bound to its revision, exact two flags and original restart mode', async () => {
  const calls = [];
  let config = d;
  globalThis.fetch = async (url,options) => {
    calls.push({url,options});
    if (options.method==='GET') return Response.json(config);
    return new Response('data: '+JSON.stringify({result:{content:[{text:JSON.stringify({ok:true,update_id:'update',apply_mode:'hot'})}]}})+'\n\n');
  };
  for (const patch of [{confirm:false},{flags:{}},{limit:9},{limit:1},{limit:2.5},{limit:'8'},{enabled:1}]) {
    expect((await post({...hot,...patch})).status).toBe(400);
  }
  expect(calls.length).toBe(0);
  expect((await post({...hot,revision:1})).status).toBe(409);
  for (const patch of [{config_update_capable:false},{alias:'B'},{node_id:'other'},{last_update:ack('pending')},
      {multi_session:{...raw,live_resize_max:undefined,slots:[],waiting:0}}]) {
    config={...d,...patch}; expect((await post({...hot,limit:2})).status).toBe(409);
  }
  config={...d,multi_session:{...raw,can_manage:false}};
  expect((await post(hot)).status).toBe(403);
  expect(calls.every(({options})=>options.method==='GET')).toBe(true);
  config=d;
  const res=await post(hot);
  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({id:'update'});
  const {options}=calls.at(-1);
  expect(options.headers.Authorization).toBe('Bearer utok_fixture');
  expect(JSON.parse(options.body).params).toEqual({name:'update_node_config',arguments:{
    network_id:'net',node_id:'n_1',base_revision:3,patch:{flags:{experimentalMultiSession:{enabled:true,maxWriteWorkers:8}}},
  }});
});

test('only the matching terminal ack AND newer, matching report can signal success', () => {
  const receipt={id:'update',at:0,choice:hot};
  const result=(patch,now=10)=>outcome(report({...d,config_revision:4,last_update:ack(),
    multi_session:{...raw,max_slots:8},...patch}),receipt,now);
  expect(result({})).toBe('applied');
  expect(result({config_revision:3})).toBe('waiting');
  expect(result({last_update:ack('restarting')})).toBe('waiting');
  expect(result({last_update:ack('applied','someone_else')})).toBe('changed');
  expect(result({multi_session:raw})).toBe('changed');
  expect(result({last_update:ack('rejected')})).toBe('rejected');
  expect(result({last_update:ack('timeout')})).toBe('unknown');
  expect(result({last_update:ack('pending')},90001)).toBe('unknown');
});
