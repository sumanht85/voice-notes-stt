export function wav(samples,rate){
  const buffer=new ArrayBuffer(44+samples.length*2), d=new DataView(buffer);
  function tag(i,s){for(const c of s)d.setUint8(i++,c.charCodeAt(0))}
  tag(0,'RIFF');tag(8,'WAVEfmt ');tag(36,'data');
  for(const [i,n] of [[4,buffer.byteLength-8],[16,16],[24,rate],[28,rate*2],[40,buffer.byteLength-44]])d.setUint32(i,n,true);
  for(const [i,n] of [[20,1],[22,1],[32,2],[34,16]])d.setUint16(i,n,true);
  samples.forEach((x,i)=>d.setInt16(44+2*i,Math.max(-32768,Math.min(32767,x*32768)),true));
  return buffer;
}
