// Run with Electron42.4.0 in the real desktop session; no GPU override flags.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-gpu-test-'));
app.setPath('userData', profile);
const timeout = setTimeout(() => { console.error('Synthetic GPU tests timed out'); app.exit(1); }, 60000);
app.whenReady().then(async () => {
  let win;
  try {
    const root = path.resolve(__dirname, '..');
    // Optional path is the built app.asar, so the same tests qualify packaged code.
    const archive = process.argv[2];
    const read = file => archive
      ? fs.readFileSync(path.join(path.resolve(archive), file), 'utf8')
      : fs.readFileSync(path.join(root, file), 'utf8');
    const source = read('app.js');
    function getFunction(name, next) {
      const start = source.indexOf(`function ${name}(`);
      return source.slice(source.lastIndexOf('async ', start) === start - 6 ? start - 6 : start,
        source.indexOf(`function ${next}(`, start)).replace(/async\s*$/, '');
    }
    win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await win.loadURL('data:text/html,<title>Studio synthetic GPU test</title>');
    const code = read('gpu-denoise.js') + '\n' +
      getFunction('applyDenoiseToCanvas', 'drawExportVignette') + '\n' +
      getFunction('renderImageWithEdit', 'getCropRect') + '\n' +
      getFunction('getCropRect', 'getCropAspect') + '\n' +
      getFunction('getCropAspect', 'buildFilter') + '\n' +
      getFunction('buildFilter', 'buildPreviewFilter') + '\n' +
      getFunction('drawExportVignette', 'loadImage') + '\n' +
      getFunction('loadImage', 'detectPreset') + '\n' +
      `const state={gpuDenoiseEnabled:false};const editedFileName=()=>"synthetic-itsz-edit.jpg";const els={gpuDenoiseStatus:{}};
       const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
       const lumaAt=(data,i)=>data[i]*0.2126+data[i+1]*0.7152+data[i+2]*0.0722;
       function assert(value,message){if(!value)throw new Error(message);}
       function pixels(w,h){const data=new Uint8ClampedArray(w*h*4);let seed=123456;
         for(let i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[i]=seed>>>24;}return data;}
       function cpu(input,w,h,amount){const data=new Uint8ClampedArray(input);
         applyDenoiseToCanvas({getImageData:()=>({data}),putImageData:()=>{}},w,h,amount);return data;}
       function compare(a,b,w,h){let max=0,sum=0,different=0;
         for(let i=0;i<a.length;i++){const delta=Math.abs(a[i]-b[i]);max=Math.max(max,delta);sum+=delta;if(delta)different++;
           const p=i>>2,x=p%w,y=Math.floor(p/w);
           if(i%4===3||x===0||y===0||x===w-1||y===h-1)assert(delta===0,'Alpha/border changed');}
         assert(max<=1,'Pixel parity exceeded one byte: '+max);return {max,mean:sum/a.length,different};}
       const cases=[];
       for(const [w,h] of [[3,3],[17,13],[256,257]])for(const amount of [1,8,30,100]){
         const input=pixels(w,h),reference=cpu(input,w,h,amount),gpu=window.itszGpuDenoise.apply(input,w,h,amount);
         assert(gpu,'Hardware GPU path unavailable: '+JSON.stringify(window.itszGpuDenoise.getStatus()));
         cases.push({w,h,amount,...compare(reference,gpu,w,h)});
       }
       const benchmarks=[];
       for(const [w,h] of [[1920,1080],[6000,4000]]){
         const input=pixels(w,h);let start=performance.now();const reference=cpu(input,w,h,30);const cpuMs=performance.now()-start;
         start=performance.now();const gpu=window.itszGpuDenoise.apply(input,w,h,30);const gpuMs=performance.now()-start;
         assert(gpu,'GPU benchmark failed');benchmarks.push({w,h,cpuMs,gpuMs,...compare(reference,gpu,w,h)});
       }
       const selected=window.itszGpuDenoise.getStatus();assert(selected.used,'Shader was not used');
       const testInput=pixels(512,512), reference=cpu(testInput,512,512,30);
       state.gpuDenoiseEnabled=true;let actual=new Uint8ClampedArray(testInput);
       applyDenoiseToCanvas({getImageData:()=>({data:actual}),putImageData:()=>{}},512,512,30);
       compare(reference,actual,512,512);assert(els.gpuDenoiseStatus.textContent.includes('GPU used'),'App integration did not use shader');
       // Availability failure must leave the normal CPU result intact.
       const gpuApply=window.itszGpuDenoise.apply;window.itszGpuDenoise.apply=()=>null;
       actual=new Uint8ClampedArray(testInput);applyDenoiseToCanvas({getImageData:()=>({data:actual}),putImageData:()=>{}},512,512,30);
       assert(actual.every((value,i)=>value===reference[i]),'CPU fallback changed');
       window.itszGpuDenoise.apply=gpuApply;
       globalThis.testResult={cases,benchmarks,selected,appIntegration:true,cpuFallbackExact:true,forcedGpuFlags:false};`;
    await win.webContents.executeJavaScript(code);
    const exportResult = await win.webContents.executeJavaScript(`(async()=>{
      const fixture=document.createElement('canvas');fixture.width=512;fixture.height=384;
      const ctx=fixture.getContext('2d');const gradient=ctx.createLinearGradient(0,0,512,384);
      gradient.addColorStop(0,'#072c8f');gradient.addColorStop(0.5,'#e06717');gradient.addColorStop(1,'#9fdbec');
      ctx.fillStyle=gradient;ctx.fillRect(0,0,512,384);ctx.fillStyle='#ffffff';ctx.fillRect(100,50,120,220);
      const photo={src:fixture.toDataURL('image/png'),width:512,height:384,name:'synthetic.png'};
      const edit={exposure:110,contrast:112,saturation:125,warmth:12,tint:-5,fade:8,vignette:15,denoise:30,crop:{enabled:true,aspect:'portrait',size:80,x:45,y:55}};
      const transform={rotation:90,flipX:-1,flipY:1};const saved=HTMLCanvasElement.prototype.toDataURL;let captured;
      HTMLCanvasElement.prototype.toDataURL=function(...args){captured=this.getContext('2d').getImageData(0,0,this.width,this.height).data;return saved.apply(this,args);};
      let cpuExport,gpuExport,cpuPixels,gpuPixels;
      try{
        state.gpuDenoiseEnabled=false;cpuExport=await renderImageWithEdit(photo,edit,transform);cpuPixels=new Uint8ClampedArray(captured);
        state.gpuDenoiseEnabled=true;gpuExport=await renderImageWithEdit(photo,edit,transform);gpuPixels=new Uint8ClampedArray(captured);
      }finally{HTMLCanvasElement.prototype.toDataURL=saved;}
      assert(cpuExport.width===gpuExport.width&&cpuExport.height===gpuExport.height,'Export dimensions changed');
      assert(gpuExport.src.startsWith('data:image/jpeg;'),'JPEG export failed');
      let max=0,sum=0;for(let i=0;i<cpuPixels.length;i++){const d=Math.abs(cpuPixels[i]-gpuPixels[i]);max=Math.max(max,d);sum+=d;}
      assert(max<=1,'Export pixels differ by more than one byte');
      return {width:gpuExport.width,height:gpuExport.height,maxPixelDelta:max,meanPixelDelta:sum/cpuPixels.length,jpegEncoded:true,cropRotationFlipFiltersVignette:true};
    })()`);
    const result = await win.webContents.executeJavaScript('globalThis.testResult');
    result.export = exportResult;
    result.features = app.getGPUFeatureStatus();
    result.gpu = await app.getGPUInfo('basic');
    result.packaged = Boolean(archive);
    console.log(JSON.stringify(result, null, 2));
    win.destroy();clearTimeout(timeout);app.quit();
  } catch (error) { console.error(error.stack);if(win)win.destroy();clearTimeout(timeout);app.exit(1); }
});
app.on('will-quit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} });
