const factory=require('../vendor/ggwave.js');
factory({print:()=>{},printErr:()=>{}}).then(g=>{
  const p=g.getDefaultParameters(); p.sampleRateInp=48000; p.sampleRateOut=48000;
  const tx=g.init(p);
  const P=g.ProtocolId;
  for (const name of ['GGWAVE_PROTOCOL_AUDIBLE_FAST','GGWAVE_PROTOCOL_AUDIBLE_NORMAL']){
   for (const vol of [10,25]){
    let ok=0,n=0;
    for(let k=0;k<12;k++){
      const msg='DD3E'+require('crypto').randomBytes(30+(k%4)*8).toString('base64url');
      const w=g.encode(tx,msg,P[name],vol); const f0=new Float32Array(w.buffer.slice(w.byteOffset,w.byteOffset+w.byteLength));
      const off=Math.floor(Math.random()*24000)+1000;
      const f=new Float32Array(f0.length+off+24000); f.set(f0,off);
      const rx=g.init(p); let res=null;
      for(let i=0;i<f.length;i+=1024){const r=g.decode(rx,new Int8Array(f.slice(i,i+1024).buffer)); if(r&&r.length) res=new TextDecoder().decode(r);}
      n++; if(res===msg) ok++; g.free(rx);
    }
    console.log(name,vol,ok+'/'+n);
   }
  }
});
