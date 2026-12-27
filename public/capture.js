class Capture extends AudioWorkletProcessor {
  constructor(){
    super();
    this.frame=new Int16Array(800);
    this.n=0;
    this.port.onmessage=()=>{this.done=true;this.flush();this.port.postMessage(null)};
  }
  flush(){
    if(!this.n)return;
    const data=this.frame.slice(0,this.n).buffer;
    this.port.postMessage(data,[data]);
    this.n=0;
  }
  process(inputs){
    if(this.done)return false;
    const frame=inputs[0]?.[0];
    if(frame)for(const x of frame){
      this.frame[this.n++]=Math.max(-32768,Math.min(32767,Math.round(x*32768)));
      if(this.n===800)this.flush();
    }
    return true;
  }
}
registerProcessor('capture',Capture);
