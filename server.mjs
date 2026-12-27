import {attachLive} from './live.mjs';
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { readFileSync } from 'node:fs';
const assets=new Map(['index.html','app.mjs','pcm.mjs','capture.js','style.css'].map(name=>[
  name==='index.html'?'/':'/'+name, readFileSync(new URL('./public/'+name,import.meta.url))
]));
const formats = new Map([
  ['audio/wav', ['wav', b => b.toString('ascii',0,4)==='RIFF' && b.toString('ascii',8,12)==='WAVE']],
  ['audio/mpeg', ['mp3', b => b.toString('ascii',0,3)==='ID3' || (b[0]===255 && (b[1]&224)===224)]],
  ['audio/flac', ['flac', b => b.toString('ascii',0,4)==='fLaC']],
  ['audio/ogg', ['ogg', b => b.toString('ascii',0,4)==='OggS']],
  ['audio/webm', ['webm', b => b.readUInt32BE(0)===0x1a45dfa3]],
  ['audio/mp4', ['m4a', b => b.toString('ascii',4,8)==='ftyp']]
]);
const limit = 24_000_000;


export function build({token, key, provider='local', request=fetch, log=console.log, timeout=90000, capacity=4, rpm=30}) {
  if (!['openai','local'].includes(provider)) throw Error('Invalid PROVIDER');
  const local=provider==='local';
  const model=local?'Systran/faster-whisper-small':'gpt-transcribe';
  const endpoint=local?'http://speech:8000':'https://api.openai.com';
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token ?? '') || (!local && (!key?.trim() || key===token)))
    throw Error('Set a 32-128 character base64url STT_TOKEN and a separate OPENAI_API_KEY for managed mode');
  const expected = Buffer.from('Bearer '+token);
  let active=0, draining=false;
  const starts=[];
  const server=createServer({headersTimeout:10000, requestTimeout:30000, connectionsCheckingInterval:1000}, async (req,res)=>{
    const id=randomUUID(), start=Date.now();
    res.setHeader('X-Request-Id',id);
    res.setHeader('Cache-Control','no-store');
    function reply(status,body) {
      if(res.destroyed || res.writableEnded) return;
      if(!req.complete) res.setHeader('Connection','close');
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(JSON.stringify(body));
    }
    const fail=(status,code)=>reply(status,{error:{code},request_id:id});
    if(req.method==='GET' && assets.has(req.url)){
      res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
      res.setHeader('Content-Type',req.url==='/'?'text/html; charset=utf-8':req.url.endsWith('.css')?'text/css':'text/javascript');
      return res.end(assets.get(req.url));
    }
    if(req.method==='GET' && req.url==='/livez') return reply(200,{live:true});
    if(req.method==='GET' && req.url==='/readyz') {
      let ready=!draining;
      if(local && ready) {
        try {
          const check=await request(endpoint+'/health',{signal:AbortSignal.timeout(2500)});
          ready=check.ok;
          await check.body?.cancel();
        } catch {ready=false}
      }
      return reply(ready?200:503,{ready});
    }
    if(req.url!=='/v1/transcriptions') return fail(404,'not_found');
    if(req.method!=='POST') {res.setHeader('Allow','POST');return fail(405,'method_not_allowed')}
    const auth=Buffer.from(req.headers.authorization ?? '');
    if(auth.length!==expected.length || !timingSafeEqual(auth,expected)){
      res.setHeader('WWW-Authenticate','Bearer');
      return fail(401,'unauthorized');
    }
    const language=req.headers['x-language'];
    if(language!==undefined && !/^[a-z]{2}$/.test(language)) return fail(400,'invalid_language');
    const type=req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if(!formats.has(type) || req.headers['content-encoding']) return fail(415,'unsupported_media');
    if(Number(req.headers['content-length'])>limit) return fail(413,'audio_too_large');
    if(draining || active>=capacity) {res.setHeader('Retry-After','2');return fail(503,'busy')}
    while(starts.length && starts[0]<=start-60000) starts.shift();
    if(starts.length>=rpm){
      res.setHeader('Retry-After',String(Math.ceil((starts[0]+60000-start)/1000)));
      return fail(429,'rate_limited');
    }
    starts.push(start);
    active++;
    const cancel=new AbortController();
    res.on('close',()=>cancel.abort());
    let bytes=0, upstream, signal;
    try {
      const chunks=[];
      for await(const chunk of req.iterator({destroyOnReturn:false})){
        bytes+=chunk.length;
        if(bytes>limit+2_000_000) return fail(413,'audio_too_large');
        if(bytes<=limit) chunks.push(chunk);
      }
      if(bytes>limit) return fail(413,'audio_too_large');
      const [ext,valid]=formats.get(type);
      const audio=Buffer.concat(chunks);
      if(bytes<12 || !valid(audio)) return fail(422,'invalid_audio');
      const body=new FormData();
      body.set('model',model);
      if(language) body.set('language',language);
      body.set('file',new Blob([audio],{type}),'audio.'+ext);
      signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(timeout)]);
      const response=await request(endpoint+'/v1/audio/transcriptions',{
        method:'POST',body,redirect:'error',signal,headers:local?{}:{Authorization:'Bearer '+key}
      });
      upstream=response.status;
      if(!response.ok){
        await response.body?.cancel();
        if([400,422].includes(upstream)) return fail(422,'audio_rejected');
        if(upstream===413) return fail(413,'audio_too_large');
        if(upstream===429) return fail(503,'provider_limited');
        return fail(502,'provider_error');
      }
      const result=await response.json();
      if(typeof result.text!=='string') return fail(502,'invalid_provider_response');
      reply(200,{text:result.text,model,request_id:id});
    } catch {
      if(!signal) fail(400,'upload_failed');
      else if(signal.aborted) fail(504,'provider_timeout');
      else fail(502,'provider_error');
    } finally {
      active--;
      log(JSON.stringify({id,status:res.writableEnded?res.statusCode:499,upstream,bytes,ms:Date.now()-start}));
    }
  });
  const stopLive=attachLive(server,{expected,endpoint,local,request});
  server.maxConnections=128;
  server.drain=()=>{draining=true;stopLive();server.close()};
  return server;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const server=build({provider:process.env.PROVIDER,token:process.env.STT_TOKEN,key:process.env.OPENAI_API_KEY});
  server.listen(8080,process.env.HOST || '127.0.0.1');
  for(const event of ['SIGINT','SIGTERM']) process.once(event,()=>server.drain());
}


