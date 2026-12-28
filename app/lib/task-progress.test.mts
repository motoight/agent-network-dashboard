import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTree, idleRecipients, intervention, preview, type TaskTree } from './task-progress.ts';

const network = 'net_test';
const root = { task_id:'a', to_name:'Editor', network_id:network, to_node_id:'n_a', depth:0, status:'running' };
const sub = { ...root, task_id:'b', to_name:'Design', to_node_id:'n_b', parent_task_id:'a', depth:1, status:'delivered' };
const done = { ...sub, task_id:'c', status:'replied', result_preview:'Ready' };
const receipt = { version:1, guarded:true, phase:'not_started', actions:['retry','transfer'],
  receipt_id:'23456789-abcd-4321-9100-000000000001', queued_at:'2026-11-01T12:00:00Z',
  reported_at:'2026-11-01T12:03:01Z', deadline_at:'2026-11-01T12:03:00Z' };
const failed = { ...sub, status:'failed', queue:receipt };
function response(children: unknown[], terminal = 0) {
  return { ok:true, root, children, summary: { total:children.length, terminal, truncated:false } };
}
const read = (children: unknown[], terminal = 0) => parseTree(response(children,terminal),'a',network);
test('projects bounded previews in tree order and preserves partial counts', () => {
  const grand = { ...sub, task_id:'z', depth:2, parent_task_id:'b' };
  const raw = response([sub,done,grand],1);
  raw.summary.truncated = true;
  const tree = parseTree(raw,'a',network)!;
  assert.deepEqual(tree.rows.map(r => r.id), ['a','b','z','c']);
  assert.equal(tree.rows.at(-1)?.preview, 'Ready');
  assert.equal(tree.truncated, true);
  assert.equal(tree.terminal, 1);
  assert.equal(read([])?.total, 0);
  assert.equal(preview('password: example'), '•••');
  assert.equal(Array.from(preview('🎯'.repeat(150))).length, 140);
});
test('rejects wrong scope, changed ids, cycles, hidden children and inconsistent counts', () => {
  for (const entry of [null, {...sub, network_id:'other'}, {...sub, depth:4},
    {...sub,task_id:'../c'}, {...sub,task_id:'a'}, {...sub,parent_task_id:'b'}]) assert.equal(read([entry]), null);
  assert.equal(read([done]), null);
  assert.equal(read([sub,sub]), null);
  for (const id of ['all','other','']) assert.equal(parseTree(response([sub]),'a',id), null);
  assert.equal(parseTree(response([]),'b',network), null);
  assert.equal(parseTree({ ...response([]),summary:{ total:1, terminal:0, truncated:false } },'a',network), null);
});
test('recall is explicit, confined to current row and ineligible after execution starts', () => {
  const input = { action:'recall', id:'b', node:'n_b', confirm:true };
  const whole = { action:'tree', id:'a', node:'n_a', confirm:true };
  const tree = read([sub])!;
  assert.equal(intervention(tree,input)?.path, '/api/tasks/b/recall');
  assert.equal(intervention(tree,whole)?.path, '/api/tasks/a/tree/recall');
  for (const change of [{ confirm:false }, {action:'tree'}, {id:'c'}, {node:'n_c'}]) {
    assert.equal(intervention(tree,{...input,...change}), null);
  }
  for (const lock of [{started_at:'now'}, {turn_id:'1'}, {runtime_submitted_at:'now'}, {stage:'thinking'},
    {diagnostic:{state:'uncertain'}}, {queue:{...receipt, phase:'claimed'}}, {status:'running'}]) {
    assert.equal(intervention(read([{...sub,...lock}])!,input), null);
  }
  const ended = parseTree({...response([]),root:{...root,status:'replied'}},'a',network)!;
  assert.equal(intervention(ended,whole), null);
});
test('a guarded, unused not-started receipt is required to retry or transfer', () => {
  const input = { action:'transfer', id:'b', node:'n_b', confirm:true, target:'n_next', revision:receipt.receipt_id };
  const tree = read([failed],1) as TaskTree;
  assert.deepEqual(intervention(tree,input), {path:'/api/tasks/b/queue/transfer',
    body:{receipt_id:receipt.receipt_id,confirm:true,target_node_id:'n_next'}});
  assert.equal(intervention(tree,{...input,action:'retry'})?.path, '/api/tasks/b/queue/retry');
  for (const change of [{ revision:'stale' }, { target:'n_b' }, { target:'' }, { target:'../escape' }]) {
    assert.equal(intervention(tree,{...input,...change}), null);
  }
  for (const invalid of [{actions:['retry']}, {outcome:'consumed'}, {phase:'attention'}, {guarded:false},
    {deadline_at:'bad'}, {version:2}, {waiting_ahead:-1}, {reported_at:'2026-10-01T12:00:00Z'}]) {
    assert.equal(intervention(read([{...failed,queue:{...receipt,...invalid}}],1)!,input), null);
  }
});
test('a waiting handoff never enables retry and disappears as soon as the Hub withdraws it', () => {
  const input = { action:'transfer', id:'b', node:'n_b', confirm:true, target:'n_next', revision:receipt.receipt_id };
  const waiting = { ...receipt, phase:'attention', actions:['transfer'], waiting_ahead:1,
    deadline_at:'2026-11-01T12:15:00Z' };
  const tree = read([{ ...sub, queue:waiting }])!;
  assert.equal(intervention(tree,input)?.path, '/api/tasks/b/queue/transfer');
  assert.equal(intervention(tree,{...input,action:'retry'}), null);
  assert.equal(intervention(tree,{...input,action:'recall'})?.path, '/api/tasks/b/recall');
  for (const change of [{actions:[]}, {actions:['retry']}, {guarded:false}, {phase:'waiting'}, {outcome:'used'},
    {deadline_at:waiting.queued_at}, {receipt_id:'invalid'}, {receipt_id:receipt.receipt_id.replace('01','09')}]) {
    assert.equal(intervention(read([{...sub,queue:{...waiting,...change}}])!,input),null);
  }
  for (const state of [{ status:'running' }, { status:'acked' }, { started_at:'now' }, { result_preview:'done' }]) {
    assert.equal(intervention(read([{...sub,queue:waiting,...state}])!,input),null);
  }
});

test('replacement receipts keep the task name and do not turn real failures into handoffs', () => {
  for (const outcome of ['transferred', 'requeued']) {
    const tree = read([{...failed,content_preview:'Check stock',result_preview:'Queue ended',queue:{...receipt,outcome}}],1)!;
    assert.equal(tree.terminal,1);
    assert.equal(tree.rows[1].status,'failed');
    assert.equal(tree.rows[1].queueState,outcome);
    assert.equal(tree.rows[1].preview,'Check stock');
    assert.equal(tree.rows[1].revision,undefined);
  }
  assert.equal(read([failed],1)!.rows[1].queueState,'not_started');
  assert.equal(read([{...failed,queue:null}],1)!.rows[1].queueState,undefined);
  assert.equal(read([{...failed,queue:{...receipt,outcome:'transferred',guarded:false}}],1)!.rows[1].queueState,undefined);
});

test('only other idle recipients from the selected network are candidates', () => {
  const idle = { status:'idle', node_id:'n_next', alias:'Proofreader', network_id:network };
  assert.deepEqual(idleRecipients([idle, idle, null, {...idle, node_id:'n_b'},
    {...idle,status:'working',node_id:'n_busy'}, {...idle,node_id:'n_other',network_id:'other'},
    {...idle,node_id:'n_x',alias:'Design'}],network,read([failed],1)!.rows[1]),
    [{node:'n_next',alias:'Proofreader'}]);
});
