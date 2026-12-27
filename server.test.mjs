import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {build} from './server.mjs';
const token='x'.repeat(40), key='test-secret';
const wav=Buffer.from('RIFF0000WAVEfake');
const headers={Authorization:'Bearer '+token,'Content-Type':'audio/wav'};
async function fixture(t,options={}){
  const logs=[];
  const server=build({provider:"openai",token,key,log:x=>logs.push(x),request:async()=>Response.json({text:'private transcript'}),...options});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const post=(body=wav,h=headers)=>fetch(url+'/v1/transcriptions',{method:'POST',headers:h,body,duplex:'half'});
  return {post,url,logs};
}
test('requires independent credentials',()=>assert.throws(()=>build({provider:"openai",token,key:token})));
test('health and upload guards',async t=>{
  const {post,url}=await fixture(t);
  for(const path of ['/livez','/readyz']) assert.equal((await fetch(url+path)).status,200);
  assert.equal((await post(wav,{})).status,401);
  assert.equal((await post(wav,{...headers,'Content-Type':'text/plain'})).status,415);
  assert.equal((await post('invalid data')).status,422);
  const {request}=await import('node:http');
  const oversized=request(url+'/v1/transcriptions',{method:'POST',headers:{...headers,'Content-Length':24000001}});
  oversized.flushHeaders();
  const [response]=await once(oversized,'response');
  assert.equal(response.statusCode,413);
  response.resume();
  oversized.end();
  async function* chunks(){for(let i=0;i<25;i++) yield Buffer.alloc(1000000)}
  assert.equal((await post(chunks())).status,413);
});
test('multipart provider contract and log privacy',async t=>{
  let call;
  const {post,logs}=await fixture(t,{request:async(url,opts)=>{
    call={url,...opts};return Response.json({text:'private transcript'});
  }});
  const r=await post(), data=await r.json();
  assert.equal(r.status,200);
  assert.equal(data.request_id,r.headers.get('x-request-id'));
  assert.equal(data.text,'private transcript');
  assert.equal(call.url,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(call.headers.Authorization,'Bearer '+key);
  assert.equal(call.body.get('model'),'gpt-transcribe');
  assert.deepEqual(Buffer.from(await call.body.get('file').arrayBuffer()),wav);
  assert.doesNotMatch(logs.join(),/private|test-secret|xxxx|RIFF/);
});
for(const [status,expected] of [[400,422],[401,502],[429,503],[500,502],[200,502]]){
  test('provider '+status+' with unexpected body',async t=>{
    const {post}=await fixture(t,{request:async()=>new Response('sensitive',{status})});
    const r=await post();
    assert.equal(r.status,expected);
    assert.doesNotMatch(await r.text(),/sensitive/);
  });
}
test('rate limit',async t=>{
  const {post}=await fixture(t,{rpm:1});
  await post();
  assert.equal((await post()).status,429);
});
test('concurrency, deadline and slot release',async t=>{
  const started=Promise.withResolvers();
  const {post}=await fixture(t,{capacity:1,timeout:150,request:async(_,opts)=>{
    started.resolve();
    await once(opts.signal,'abort');throw Error();
  }});
  const pending=post();
  await started.promise;
  assert.equal((await post()).status,503);
  assert.equal((await pending).status,504);
  assert.equal((await post('bad')).status,422);
});
test('local mode keeps credentials out of the model server',async t=>{
  let call;
  const {post}=await fixture(t,{provider:'local',request:async(url,opts)=>{
    call={url,...opts};return Response.json({text:'hello'});
  }});
  const result=await (await post()).json();
  assert.equal(call.url,'http://speech:8000/v1/audio/transcriptions');
  assert.deepEqual(call.headers,{});
  assert.equal(result.model,'Systran/faster-whisper-small');
});
import {wav as encode} from './public/pcm.mjs';
import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
test('microphone sends 50ms frames and flushes tail',()=>{
  const events=[];
  let Processor;
  runInNewContext(readFileSync('public/capture.js','utf8'),{
    sampleRate:16000,AudioWorkletProcessor:class {port={postMessage:x=>events.push(x)}},
    registerProcessor:(_,P)=>Processor=P
  });
  const capture=new Processor();
  capture.process([[new Float32Array(97000).fill(.25)]]);
  capture.port.onmessage();
  assert.equal(events.length,123);
  assert.equal(events[0].byteLength,1600);
  assert.equal(events.at(-2).byteLength,400);
  assert.equal(events.at(-1),null);
  assert.equal(new Int16Array(events[0])[0],8192);
  const view=new DataView(encode(new Float32Array(1000).fill(.25),16000));
  assert.equal(view.getUint32(24,true),16000);
  assert.equal(view.getUint32(40,true),2000);
  assert.equal(view.getInt16(44,true),8192);
});
test('language hint, bad hint and static client',async t=>{
  let language;
  const {post,url}=await fixture(t,{request:async(_,o)=>{
    language=o.body.get('language');return Response.json({text:'नमस्ते'});
  }});
  assert.equal((await post(wav,{...headers,'X-Language':'Hindi'})).status,400);
  assert.equal((await (await post(wav,{...headers,'X-Language':'hi'})).json()).text,'नमस्ते');
  assert.equal(language,'hi');
  for(const path of ['/','/pcm.mjs','/app.mjs','/capture.js','/style.css'])assert.equal((await fetch(url+path)).status,200);
  assert.equal((await fetch(url+'/server.mjs')).status,404);
});
test('model outage fails readiness only',async t=>{
  const {url}=await fixture(t,{provider:'local',request:async()=>{throw Error()}});
  assert.equal((await fetch(url+'/readyz')).status,503);
  assert.equal((await fetch(url+'/livez')).status,200);
});

import WebSocket from 'ws';
test('stream authenticates, sends provisional text before stop and commits once',async t=>{
  let model;
  const {url}=await fixture(t,{provider:'local',request:async(_,o)=>{
    model=o.body.get('model');
    return Response.json({text:'hello'});
  }});
  const connect=()=>new WebSocket(url.replace('http','ws')+'/v1/live',{origin:url});
  const bad=connect();
  await once(bad,'open');
  bad.send('{}');
  assert.equal((await once(bad,'close'))[0],1008);
  const ws=connect();
  await once(ws,'open');
  ws.send(JSON.stringify({token,language:'en'}));
  assert.equal(JSON.parse((await once(ws,'message'))[0]).type,'ready');
  const types=[];
  ws.on('message',data=>types.push(JSON.parse(data).type));
  for(let i=0;i<16;i++)ws.send(Buffer.alloc(1600,12));
  await once(ws,'message');
  assert.deepEqual(types,['partial']);
  assert.equal(model,'Systran/faster-whisper-tiny');
  ws.send('stop');
  await once(ws,'close');
  assert.deepEqual(types,['partial','final','done']);
});

