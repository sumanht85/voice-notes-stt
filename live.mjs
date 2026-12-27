import {WebSocketServer} from 'ws';
import {timingSafeEqual} from 'node:crypto';
import {wav} from './public/pcm.mjs';

export function attachLive(server,{expected,endpoint,local,request}){
  const sockets=new WebSocketServer({noServer:true,maxPayload:3200,perMessageDeflate:false});
  server.on('upgrade',(req,socket,head)=>{
    if(!local || req.url!=='/v1/live' || sockets.clients.size>=6 ||
      !['http://','https://'].some(prefix=>req.headers.origin===prefix+req.headers.host)){
      socket.destroy();return;
    }
    sockets.handleUpgrade(req,socket,head,ws=>session(ws));
  });
  function session(ws){
    let language,authenticated=false,finished=false,working=false;
    let samples=[],quiet=0,spoken=false,revision=0,last=0;
    const queue=[];
    const controller=new AbortController();
    const send=message=>{if(ws.readyState===1)ws.send(JSON.stringify(message))};
    const close=(code,reason)=>{ws.close(code,reason);controller.abort()};
    let deadline=setTimeout(()=>close(1008,'Authentication timeout'),5000);
    const idle=setTimeout(()=>close(1008,'Audio timeout'),15000);
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{controller.abort();clearTimeout(deadline);clearTimeout(idle)});
    function commit(){
      if(spoken)queue.push(Float32Array.from(samples));
      samples=[];spoken=false;quiet=0;last=0;revision++;
      if(queue.length>4)close(1013,'Model overloaded');
    }
    async function pump(){
      if(working || controller.signal.aborted)return;
      const final=queue.length>0;
      if(!final && (!spoken || samples.length-last<12800)){
        if(finished){send({type:'done'});close(1000,'Complete')}
        return;
      }
      const current=revision;
      const audio=final?queue.shift():Float32Array.from(samples);
      if(!final)last=samples.length;
      working=true;
      try{
        const body=new FormData();
        body.set('model','Systran/faster-whisper-tiny');
        body.set('file',new Blob([wav(audio,16000)],{type:'audio/wav'}),'live.wav');
        if(language)body.set('language',language);
        const r=await request(endpoint+'/v1/audio/transcriptions',{method:'POST',body,redirect:'error',
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(25000)])});
        if(!r.ok){await r.body?.cancel();throw Error()}
        const data=await r.json();
        if(typeof data.text!=='string')throw Error();
        if(final || current===revision)send({type:final?'final':'partial',text:data.text.trim()});
      }catch{close(1011,'Live transcription unavailable')}
      finally{working=false}
      void pump();
    }
    let start=0,count=0;
    ws.on('message',(data,binary)=>{
      if(ws.readyState!==1)return;
      if(!authenticated){
        try{
          if(binary)throw Error();
          const msg=JSON.parse(data.toString());
          const auth=Buffer.from('Bearer '+msg.token);
          if(auth.length!==expected.length || !timingSafeEqual(auth,expected) ||
            (msg.language && !/^[a-z]{2}$/.test(msg.language)))throw Error();
          if([...sockets.clients].filter(s=>s.live).length>=2)return close(1013,'Live capacity reached');
          language=msg.language;
          authenticated=ws.live=true;
          clearTimeout(deadline);
          deadline=setTimeout(()=>close(1008,'Session limit reached'),30*60000);
          start=Date.now();
          send({type:'ready'});
        }catch{close(1008,'Check your API token')}
        return;
      }
      if(finished)return close(1008,'Stream ended');
      idle.refresh();
      if(!binary){
        if(data.toString()!=='stop')return close(1008,'Expected stop');
        finished=true;clearTimeout(idle);commit();void pump();return;
      }
      count+=data.length/2;
      if(!data.length || data.length%2 || count>32000+(Date.now()-start)*16)return close(1008,'Invalid audio rate');
      let peak=0;
      for(let i=0;i<data.length;i+=2){
        const x=data.readInt16LE(i)/32768;
        samples.push(x);peak=Math.max(peak,Math.abs(x));
      }
      if(peak>.009){quiet=0;spoken=true}else quiet+=data.length/2;
      if(!spoken && samples.length>3200)samples=samples.slice(-3200);
      if(spoken && (quiet>=8000 || samples.length>=128000))commit();
      void pump();
    });
  }
  server.once('close',()=>sockets.close());
  return ()=>{for(const ws of sockets.clients)ws.close(1001,'Service restarting')};
}
