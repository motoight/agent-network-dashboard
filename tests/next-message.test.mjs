import { test, expect } from 'bun:test';
import { capacity } from '../app/lib/chat-sessions.ts';
import { nextMessage, uploadMeta, pinnedToPrimary } from '../app/lib/next-message.ts';

const raw = {version:1,enabled:true,primary_slot:1,max_slots:3,live_resize_max:8,slots:[],waiting:0,
  image_workers:true,attachment_workers:true};
const state = capacity(raw);
const png = { name:'day.png',type:'image/png' };
const txt = { name:'day.txt',type:'text/plain' };
const blank = { name:'day',type:'application/octet-stream' };
const binary = { name:'day.bin',type:'application/octet-stream' };
const files = [{name:png.name, mime:png.type,file_id:'photo'}];
const images = {node:'n1',kind:'images'};
const attachments = {node:'n1',kind:'attachments'};
const plan = (text,files=[],pin=false,s=state) => nextMessage(s,'n1',text,files,pin);

test('one-send routing respects typed directives, commands, mentions and unreported capacity', () => {
  expect(plan('next')).toEqual({mode:'auto'});
  expect(plan('next',[],true)).toEqual({mode:'primary'});
  for (const msg of [' /MAIN  now','/主会话 下一条']) expect(plan(msg,[],true)?.mode).toBe('command');
  for (const msg of ['@B next',' /btw now','/main','/mainland e']) expect(plan(msg,[],true)).toBeUndefined();
  expect(plan('x',[],true,null)).toBeUndefined();
  expect(nextMessage(state,undefined,'x',[],true)).toBeUndefined();
});

test('pin unsupported attachments, use image protocol before mixed protocol', () => {
  expect(plan('',[png])?.hint).toEqual(images);
  expect(plan('',[txt,png,blank])?.hint).toEqual(attachments);
  expect(plan('x',[png],true)).toEqual({mode:'primary'});
  expect(plan('x',[png,binary])).toEqual({mode:'pinned'});
  expect(plan('「quoted」\nnext',[png])).toEqual({mode:'pinned'});
  expect(plan('x',[txt],false,capacity({...raw,attachment_workers:false}))).toEqual({mode:'pinned'});
  expect(plan('x',[png],false,capacity({...raw,live_resize_max:undefined}))).toEqual({mode:'pinned'});
});

test('derive a single protocol hint from distinct structured uploads only', () => {
  expect(uploadMeta({...images,count:99,extra:'no'},files,'x')).toEqual({parallel_images:{node_id:'n1',count:1}});
  expect(uploadMeta(attachments,[...files,{name:'z.csv',file_id:'doc'}],'x')).toEqual({parallel_attachments:{node_id:'n1',count:2}});
  for (const args of [[images,files,'/main use'],[images,files,'「quoted」\nnext'],[images,[...files,...files],'x'],
    [images,[txt],'x'],[images,[],'x'],[images,[{file_id:'pdf',name:'report.pdf'}],'x'],
    [attachments,[{file_id:'f',name:'z.zip'}],'x'],[{node:'n1',kind:'anything'},files,'x']]) {
    expect(uploadMeta(...args)).toEqual({});
  }
});

test('waiting inference follows original metadata and never a label or a later selection', () => {
  expect(pinnedToPrimary('/main check',null,'n1')).toBe(true);
  expect(pinnedToPrimary('[Dashboard 附件]',null,'n1')).toBe(false);
  expect(pinnedToPrimary('files',JSON.stringify({attachments:files}),'n1')).toBe(true);
  for (const key of ['parallel_images','parallel_attachments']) {
    expect(pinnedToPrimary('files',JSON.stringify({attachments:files,[key]:{node_id:'n1',count:1}}),'n1')).toBe(false);
  }
});
