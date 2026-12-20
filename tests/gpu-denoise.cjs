const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../gpu-denoise.js'),'utf8');
function create(getContext){
 const window={};let attempts=0;
 vm.runInNewContext(source,{window,document:{createElement:()=>({getContext:(...args)=>{attempts++;return getContext(...args)},addEventListener(){}})},Uint8Array});
 return {api:window.itszGpuDenoise,attempts:()=>attempts};
}
test('unavailable WebGL returns fallback without changing source or retry loops',()=>{
 const h=create(()=>null),pixels=new Uint8ClampedArray(36).fill(123);
 assert.equal(h.api.apply(pixels,3,3,30),null);
 assert.equal(h.api.apply(pixels,3,3,30),null);
 assert.ok(pixels.every(x=>x===123));assert.equal(h.attempts(),1);assert.equal(h.api.getStatus().used,false);
});
test('software renderer is not claimed as hardware acceleration',()=>{
 const h=create(()=>({getExtension:()=>({UNMASKED_RENDERER_WEBGL:1}),getParameter:()=> 'ANGLE SwiftShader Device'}));
 assert.equal(h.api.apply(new Uint8ClampedArray(36),3,3,30),null);assert.equal(h.api.getStatus().used,false);
});
test('zero strength and tiny images do not initialize a GPU',()=>{
 const h=create(()=>{throw new Error('must not initialize')});
 assert.equal(h.api.apply(new Uint8ClampedArray(36),3,3,0),null);
 assert.equal(h.api.apply(new Uint8ClampedArray(16),2,2,30),null);assert.equal(h.attempts(),0);
});
test('lost context refuses shader work and falls back',()=>{
 const gl={VERTEX_SHADER:1,FRAGMENT_SHADER:2,COMPILE_STATUS:3,LINK_STATUS:4,DITHER:5,
 getExtension:()=>({UNMASKED_RENDERER_WEBGL:1}),getParameter:()=> 'NVIDIA synthetic',
 createProgram:()=>({}),createShader:()=>({}),shaderSource(){},compileShader(){},getShaderParameter:()=>true,attachShader(){},
 linkProgram(){},getProgramParameter:()=>true,deleteShader(){},disable(){},isContextLost:()=>true,bindFramebuffer(){}};
 const h=create(()=>gl);assert.equal(h.api.apply(new Uint8ClampedArray(36),3,3,30),null);assert.equal(h.api.getStatus().used,false);
});
