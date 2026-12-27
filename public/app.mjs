const get=id=>document.getElementById(id);
const start=get('start'),token=get('token'),lang=get('lang'),state=get('state'),notes=get('notes');
const names=new Intl.DisplayNames(['en'],{type:'language'});
for(const code of 'ar bn zh nl en fr de gu hi id it ja kn ko ml mr ne pa pt ru es ta te tr ur vi'.split(' ')){
  lang.add(new Option(names.of(code),code));
}
const draft=get('draft'),final=get('final');
get('clear').onclick=()=>{draft.textContent=final.textContent=''};
let session;
function stop(){
  if(!session || session.stopping)return;
  session.stopping=true;
  start.disabled=true;
  state.textContent='Finishing…';
  session.node.port.postMessage('stop');
}
start.onclick=async()=>{
  if(session)return stop();
  if(!token.value.trim()){state.textContent='Enter your API token';return}
  start.disabled=lang.disabled=token.disabled=true;
  state.textContent='Connecting…';
  const s={};
  function cleanup(message){
    if(s.closed)return;
    s.closed=true;
    s.stream?.getTracks().forEach(t=>t.stop());
    s.ctx?.close();
    s.ws?.close();
    session=null;
    state.textContent=message;
    start.textContent='●   Start microphone';
    start.disabled=lang.disabled=token.disabled=false;
  }
  try{
    const ctx=s.ctx=new AudioContext({sampleRate:16000});
    await ctx.resume();
    await ctx.audioWorklet.addModule('/capture.js');
    const ws=s.ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/v1/live');
    ws.onopen=()=>ws.send(JSON.stringify({token:token.value.trim(),language:lang.value}));
    ws.onclose=e=>cleanup(e.reason || 'Live connection lost');
    ws.onmessage=async event=>{
      const msg=JSON.parse(event.data);
      if(msg.type==='done')return cleanup('Stopped');
      if(msg.type==='partial'){draft.textContent=msg.text;return}
      if(msg.type==='final'){
        draft.textContent='';
        if(msg.text)final.textContent+=msg.text+' ';
        return;
      }
      if(msg.type!=='ready')return;
      try{
        const stream=s.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
        if(s.closed){stream.getTracks().forEach(t=>t.stop());return}
        const node=s.node=new AudioWorkletNode(ctx,'capture',{channelCount:1,channelCountMode:'explicit'});
        node.port.onmessage=({data})=>{
          if(ws.readyState!==1)return;
          if(data===null){stream.getTracks().forEach(t=>t.stop());ws.send('stop');return}
          if(ws.bufferedAmount>96000)return cleanup('Network too slow');
          ws.send(data);
        };
        ctx.createMediaStreamSource(stream).connect(node).connect(ctx.destination);
        session=s;
        stream.getAudioTracks()[0].onended=stop;
        draft.textContent='';
        state.textContent='Listening';
        start.textContent='■   Stop microphone';
        start.disabled=false;
      }catch(e){cleanup('Microphone unavailable • '+e.message)}
    };
  }catch(e){cleanup(e.message)}
};
