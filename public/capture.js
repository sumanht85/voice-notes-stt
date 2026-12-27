class Capture extends AudioWorkletProcessor {
  constructor(){
    super();
    this.samples=new Float32Array(sampleRate*6);
    this.n=this.quiet=0;
    this.port.onmessage=()=>{this.done=true;this.flush();this.port.postMessage(null)};
  }
  flush(){
    if(this.n>this.quiet)this.port.postMessage(this.samples.slice(0,this.n));
    this.n=this.quiet=0;
  }
  process(inputs){
    if(this.done)return false;
    const frame=inputs[0]?.[0];
    if(!frame)return true;
    const quiet=frame.every(v=>Math.abs(v)<0.012);
    for(const x of frame){
      this.samples[this.n++]=x;
      this.quiet=quiet?this.quiet+1:0;
      if(this.n===this.samples.length || (this.n>=sampleRate*3 && this.quiet>sampleRate*.4))this.flush();
    }
    return true;
  }
}
registerProcessor('capture',Capture);
