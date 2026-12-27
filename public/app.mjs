import {wav} from './pcm.mjs';
const get=id=>document.getElementById(id);
const start=get('start'),token=get('token'),lang=get('lang'),state=get('state'),notes=get('notes');
const names=new Intl.DisplayNames(['en'],{type:'language'});
for(const code of 'ar bn zh nl en fr de gu hi id it ja kn ko ml mr ne pa pt ru es ta te tr ur vi'.split(' ')){
  lang.add(new Option(names.of(code),code));
}
get('clear').onclick=()=>{notes.textContent=''};
let session;
function stop(){
  if(!session || session.stopping)return;
  session.stopping=true;
  start.disabled=true;
  state.textContent='Finishing…';
  session.stream.getTracks().forEach(t=>t.stop());
  session.node.port.postMessage('stop');
}
start.onclick=async()=>{
  if(session)return stop();
  if(!token.value.trim()){state.textContent='Enter your API token';return}
  start.disabled=lang.disabled=token.disabled=true;
  let ctx,stream;
  try {
    ctx=new AudioContext();
    await ctx.resume();
    await ctx.audioWorklet.addModule('/capture.js');
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
    const node=new AudioWorkletNode(ctx,'capture',{channelCount:1,channelCountMode:'explicit'});
    const s=session={node,stream,pending:0,tail:Promise.resolve()};
    const headers={'Content-Type':'audio/wav',Authorization:'Bearer '+token.value.trim()};
    if(lang.value)headers['X-Language']=lang.value;
    node.port.onmessage=async({data})=>{
      if(data===null){
        await ctx.close();
        await s.tail;
        state.textContent=s.error || 'Stopped';
        start.textContent='●   Start microphone';
        session=null;
        start.disabled=lang.disabled=token.disabled=false;
        return;
      }
      if(s.error)return;
      if(s.pending>=4){s.error='Stopped • model fell behind, last audio omitted';stop();return}
      s.pending++;
      s.tail=s.tail.then(async()=>{
        if(s.failed)return;
        try{
          const r=await fetch('/v1/transcriptions',{method:'POST',headers,body:wav(data,ctx.sampleRate),signal:AbortSignal.timeout(100000)});
          const result=await r.json();
          if(!r.ok)throw Error(result.error.code);
          if(result.text.trim())notes.textContent+=result.text.trim()+' ';
        }catch(e){s.failed=true;s.error='Stopped • '+e.message;stop()}
        finally{s.pending--}
      });
    };
    ctx.createMediaStreamSource(stream).connect(node).connect(ctx.destination);
    stream.getAudioTracks()[0].onended=stop;
    state.textContent='Listening';
    start.textContent='■   Stop microphone';
    start.disabled=false;
  }catch(e){
    stream?.getTracks().forEach(t=>t.stop());
    await ctx?.close();
    session=null;
    state.textContent='Microphone unavailable • '+e.message;
    start.disabled=lang.disabled=token.disabled=false;
  }
};
