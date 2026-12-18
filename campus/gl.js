"use strict";
// Native WebGL2 renderer for the streamed campus. Blender coordinates: X / Y on the ground, Z up, metres.
// One vertex format everywhere (16 bytes: u16 position on a lattice, u16 material, i8 normal, u16 uv);
// materials live in a small float texture, tiling scans in one texture array, so a tile is one draw
// call plus one per instanced mesh.
function createRenderer(canvas, manifest, look) {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    alpha: false,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  if (!gl) throw new Error("Enable WebGL 2 in your browser to explore the campus.");
  const coarse = matchMedia("(pointer:coarse)").matches;

  // ---------- programs ----------
  const COMMON = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in float aMat;
layout(location=2) in vec3 aNorm;
layout(location=3) in vec2 aUV;
layout(location=4) in vec4 aR0;
layout(location=5) in vec4 aR1;
layout(location=6) in vec4 aR2;
layout(location=7) in float aThin;
uniform vec3 uQO,uQS;
uniform highp sampler2D uMats;
vec3 place(){vec4 l=vec4(aPos*uQS+uQO,1.);return vec3(dot(aR0,l),dot(aR1,l),dot(aR2,l));}
`;
  const SKY = `
uniform vec3 uSun,uHaze;
vec3 skyColor(vec3 r){
  float h=clamp(r.z,0.,1.);
  vec3 c=mix(uHaze,vec3(.19,.36,.74),pow(h,.55));
  float s=max(dot(r,uSun),0.);
  c+=vec3(1.,.82,.6)*(.18*pow(s,8.)+.5*pow(s,180.));
  return mix(c,uHaze*vec3(.62,.66,.6),smoothstep(0.,-.35,r.z));
}`;
  const TONE = `
uniform float uExposure;uniform vec2 uGrade;
// AgX (minimal fit by B. Wrensch), with a little added contrast and colour for a punchy daylight look.
vec3 tone(vec3 c){
  c=mat3(.8425,.0423,.0424,.0784,.8785,.0784,.0792,.0792,.8791)*max(c*uExposure,vec3(1e-6));
  c=clamp((log2(c)+12.47393)/16.5,0.,1.);
  vec3 c2=c*c,c4=c2*c2;
  c=15.5*c4*c2-40.14*c4*c+31.96*c4-6.868*c2*c+.4298*c2+.1191*c-.00232;
  c=mat3(1.1969,-.0529,-.053,-.098,1.1519,-.098,-.099,-.099,1.1511)*c;
  c=pow(clamp(c,0.,1.),vec3(uGrade.x));
  float l=dot(c,vec3(.2126,.7152,.0722));
  return clamp(mix(vec3(l),c,uGrade.y),0.,1.);
}`;
  const sceneVS =
    COMMON +
    `uniform vec3 uEye,uF,uR,uU;uniform vec4 uProj;
out vec3 vP,vN;out vec2 vUV;flat out vec4 vM0,vM1,vM2,vM3;flat out float vThin;
void main(){
  vP=place();vThin=aThin;
  vN=vec3(dot(aR0.xyz,aNorm),dot(aR1.xyz,aNorm),dot(aR2.xyz,aNorm));
  vUV=vec2(aUV.x,1.-aUV.y);
  int m=int(aMat+.5);
  vM0=texelFetch(uMats,ivec2(0,m),0);vM1=texelFetch(uMats,ivec2(1,m),0);
  vM2=texelFetch(uMats,ivec2(2,m),0);vM3=texelFetch(uMats,ivec2(3,m),0);
  vec3 v=vP-uEye;float d=dot(v,uF);
  gl_Position=vec4(dot(v,uR)/uProj.x,dot(v,uU)/uProj.y,uProj.z*d+uProj.w,d);
}`;
  const sceneFS =
    `#version 300 es
precision highp float;precision highp sampler2DArray;precision highp sampler2DShadow;
in vec3 vP,vN;in vec2 vUV;flat in vec4 vM0,vM1,vM2,vM3;flat in float vThin;
uniform vec3 uEye,uLx,uLy;uniform float uThin;
uniform sampler2DArray uTex,uNrm;
uniform sampler2DShadow uSh0,uSh1;
uniform vec4 uCas0,uCas1;uniform vec4 uCasD;
uniform vec2 uFog;uniform int uReady,uGlass,uCoverage;
out vec4 color;
float alphaOut=1.;` +
    SKY +
    TONE +
    `
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
float pcf(sampler2DShadow m,vec3 q,float t){float s=0.;
  for(int x=-1;x<2;x++)for(int y=-1;y<2;y++)s+=texture(m,q+vec3(vec2(x,y)*t,0.));return s/9.;}
// Two sun cascades in the sun's own frame: a sharp one round the viewer and a wide one beyond it.
float sunlight(vec3 p,vec3 ng,float lift){
  float slope=1.-abs(dot(ng,uSun));
  vec3 n=dot(ng,uSun)<0.?-ng:ng;
  vec3 p1=p+n*(uCas1.w*uCasD.w*2.4+lift);
  vec3 s1=vec3(dot(p1,uLx),dot(p1,uLy),dot(p1,uSun));
  vec3 b=vec3((s1.xy-uCas1.xy)/uCas1.w,-(s1.z-uCas1.z)/uCasD.y);
  float eb=max(abs(b.x),abs(b.y)),far=1.;
  if(eb<1.&&abs(b.z)<1.){
    vec3 q=b*.5+.5;q.z-=uCas1.w*uCasD.w*(.5+1.6*slope)/uCasD.y;
    far=mix(pcf(uSh1,q,uCasD.w),1.,smoothstep(.86,1.,eb));
  }
  vec3 p0=p+n*(uCas0.w*uCasD.z*2.+lift);
  vec3 s0=vec3(dot(p0,uLx),dot(p0,uLy),dot(p0,uSun));
  vec3 a=vec3((s0.xy-uCas0.xy)/uCas0.w,-(s0.z-uCas0.z)/uCasD.x);
  float ea=max(abs(a.x),abs(a.y));
  if(ea>=1.||abs(a.z)>=1.)return far;
  vec3 q=a*.5+.5;q.z-=uCas0.w*uCasD.z*(.4+1.4*slope)/uCasD.x;
  return mix(pcf(uSh0,q,uCasD.z),far,smoothstep(.82,1.,ea));
}
void main(){
  vec3 ng=normalize(vN);if(!gl_FrontFacing)ng=-ng;
  vec3 n=ng,v=uEye-vP;float dist=length(v);v/=dist;
  vec3 albedo=vM0.rgb;float rough=vM0.a,metal=vM2.z;
  int layer=int(vM2.x),uvLayer=int(vM3.x),mask=int(vM3.y);bool leaf=vM3.z>.5;
  if(vThin>0.){
    // Parts thinner than a pixel (roof ribs, rails, joints) shimmer: dissolve them before that.
    float reach=vThin*.01*uThin,keep=clamp((reach-dist)/(.4*reach),0.,1.);
    if(keep<(uCoverage==1?.06:.5))discard;
    alphaOut=uCoverage==1?keep:1.;
  }
  float cover=1.;
  if(mask>=0&&(uReady>>mask&1)==1){
    // Cut-out cards: sharp up close, and through multisample coverage (not all-or-nothing) far away.
    cover=texture(uTex,vec3(vUV,float(mask))).r;
    float edge=clamp((cover-.3)/max(fwidth(cover),.02)+.5,0.,1.);
    if(edge<(uCoverage==1?.06:.5))discard;
    alphaOut*=uCoverage==1?edge:1.;
  }
  if(uvLayer>=0&&(uReady>>uvLayer&1)==1)albedo=texture(uTex,vec3(vUV,float(uvLayer))).rgb/max(cover,.25);
  // Box projection in world metres, as in the Blender materials. Pick the plane before taking
  // derivatives so the seam between two planes does not select a blurry mip.
  vec3 a=abs(ng),dx=dFdx(vP),dy=dFdy(vP);
  vec2 st,sx,sy;vec3 tu,tv;
  if(a.z>.64){st=vP.xy;sx=dx.xy;sy=dy.xy;tu=vec3(1,0,0);tv=vec3(0,1,0);}
  else if(a.x>a.y){st=vP.yz;sx=dx.yz;sy=dy.yz;tu=vec3(0,1,0);tv=vec3(0,0,1);}
  else{st=vP.xz;sx=dx.xz;sy=dy.xz;tu=vec3(1,0,0);tv=vec3(0,0,1);}
  if(layer>=0&&(uReady>>layer&1)==1){
    float k=1./vM2.y;vec3 uvw=vec3(st*k,float(layer));
    vec3 t=textureGrad(uTex,uvw,sx*k,sy*k).rgb;
    // Far away a tiling scan turns into a visible grid: fade to a second, larger repeat.
    vec3 wide=textureGrad(uTex,vec3(st*k*.23+.37,float(layer)),sx*k*.23,sy*k*.23).rgb;
    t=mix(t,sqrt(t*wide)*1.02,smoothstep(50.,220.,dist)*.6);
    t=mix(vec3(dot(t,vec3(.2126,.7152,.0722))),t,vM1.a)*vM1.rgb;
    albedo=t*(.88+.22*(.6*noise(st*.33)+.4*noise(st*1.7+7.)));
    vec2 r=textureGrad(uNrm,uvw,sx*k,sy*k).rg-.5;
    n=normalize(n+(tu*r.x+tv*r.y)*1.5*(1.-smoothstep(25.,90.,dist)));
  }else if(!leaf&&vM2.w<.5)albedo*=.93+.12*noise(st*.6);
  if(leaf)n=normalize(mix(n,vec3(0,0,1),mask>=0?.6:.18));
  float ndl=dot(n,uSun);
  // Canopy clumps are coarse smooth-shaded balls: lift the lookup so facets do not shadow themselves.
  float lit=sunlight(vP,ng,leaf?(mask>=0?.7:2.5):0.);
  // Leaves pass light: wrap the sun term and keep some glow on the far side.
  float direct=leaf?max((ndl+.55)/1.55,0.)*mix(.55,1.,lit):max(ndl,0.)*lit;
  vec3 sunC=vec3(1.,.9,.76)*3.3;
  vec3 sky=mix(vec3(.34,.29,.22),vec3(.50,.64,.86),.5+.5*n.z)*.92;
  // Warm light thrown back up by sunlit ground onto walls and soffits.
  sky+=vec3(.2,.14,.08)*(1.-abs(n.z))*mix(.4,1.,lit);
  if(leaf)sky*=mix(.62,1.,smoothstep(-.2,.9,ng.z));
  vec3 f0=mix(vec3(.04),albedo,metal);
  vec3 h=normalize(uSun+v);float nh=max(dot(n,h),0.),nv=max(dot(n,v),.001);
  float al=max(rough*rough,.03),d=nh*nh*(al*al-1.)+1.;
  vec3 fres=f0+(1.-f0)*pow(1.-max(dot(h,v),0.),5.);
  vec3 spec=fres*min(al*al/(3.1416*d*d),30.)*.25*max(ndl,0.)*lit*sunC;
  vec3 env=skyColor(reflect(-v,n))*(f0+(max(vec3(1.-rough),f0)-f0)*pow(1.-nv,5.))*(1.-rough)*(1.-rough);
  vec3 c=albedo*(1.-metal)*(sunC*direct+sky)+spec+env*(leaf?0.:1.);
  float alpha=alphaOut;
  if(uGlass==1){
    float fr=.06+.94*pow(1.-nv,5.);
    c=mix(albedo*.16,skyColor(reflect(-v,n)),fr)+spec*4.;
    alpha=mix(.34,.92,fr);
  }
  float fog=1.-exp(-pow(dist*uFog.x,uFog.y));
  color=vec4(tone(mix(c,uHaze,fog)),alpha);
}`;
  const depthVS =
    COMMON +
    `uniform vec3 uSun,uLx,uLy;uniform vec4 uCas;uniform float uDepth;
out vec2 vUV;flat out float vMask;
void main(){
  vec3 p=place();vUV=vec2(aUV.x,1.-aUV.y);
  vMask=texelFetch(uMats,ivec2(3,int(aMat+.5)),0).y;
  gl_Position=vec4((dot(p,uLx)-uCas.x)/uCas.w,(dot(p,uLy)-uCas.y)/uCas.w,-(dot(p,uSun)-uCas.z)/uDepth,1.);
}`;
  const depthFS = `#version 300 es
precision highp float;precision highp sampler2DArray;
in vec2 vUV;flat in float vMask;uniform sampler2DArray uTex;uniform int uReady;
void main(){int m=int(vMask);if(m>=0&&(uReady>>m&1)==1&&texture(uTex,vec3(vUV,vMask)).r<.3)discard;}`;
  const screenVS = `#version 300 es
out vec2 vS;
void main(){vS=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(vS,1.,1.);}`;
  const skyFS =
    `#version 300 es
precision highp float;
in vec2 vS;uniform vec3 uF,uR,uU;uniform vec4 uProj;uniform sampler2D uPano;uniform float uPanoOn,uTurn;
out vec4 color;` +
    SKY +
    TONE +
    `
void main(){
  vec3 r=normalize(uF+uR*vS.x*uProj.x+uU*vS.y*uProj.y);
  vec3 c=skyColor(r);
  if(uPanoOn>.5){
    vec2 uv=vec2(.5-atan(r.y,r.x)/6.283185+uTurn,.5-asin(clamp(r.z,-1.,1.))/3.141593);
    vec2 gx=dFdx(uv),gy=dFdy(uv);gx.x-=round(gx.x);gy.x-=round(gy.x);
    vec3 p=textureGrad(uPano,uv,gx,gy).rgb;
    c=mix(c,p*p*1.7,smoothstep(.0,.16,r.z));
  }
  color=vec4(tone(c),1.);
}`;
  // Ambient occlusion from the resolved depth buffer (half resolution), then a small blur while
  // compositing. Works on the sky-lit look only: it darkens creases, feet of walls and under eaves.
  const aoFS = `#version 300 es
precision highp float;
in vec2 vS;uniform sampler2D uDepth;uniform vec4 uProj;uniform vec2 uPixel;uniform float uRadius;
out vec4 color;
float eyeDepth(vec2 uv){return uProj.w/(textureLod(uDepth,uv,0.).r*2.-1.-uProj.z);}
vec3 eyePos(vec2 uv){float d=eyeDepth(uv);return vec3((uv*2.-1.)*uProj.xy*d,d);}
void main(){
  // This pass is half size: land on a full-size depth texel so the neighbours below are exact.
  vec2 uv=(floor((vS*.5+.5)/uPixel)+.5)*uPixel;
  vec3 p=eyePos(uv);
  if(p.z>1500.){color=vec4(1.);return;}
  // Pick the smaller depth step on each axis so the normal survives silhouette edges.
  vec3 l=p-eyePos(uv-vec2(uPixel.x,0.)),r=eyePos(uv+vec2(uPixel.x,0.))-p;
  vec3 b=p-eyePos(uv-vec2(0.,uPixel.y)),t=eyePos(uv+vec2(0.,uPixel.y))-p;
  vec3 n=normalize(cross(abs(l.z)<abs(r.z)?l:r,abs(b.z)<abs(t.z)?b:t));
  if(n.z>0.)n=-n;
  float radius=uRadius*clamp(p.z*.06,.35,6.);
  float spin=6.2832*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  float sum=0.;
  for(int i=0;i<12;i++){
    float f=(float(i)+.5)/12.,ang=spin+f*14.66;
    vec2 o=vec2(cos(ang),sin(ang))*sqrt(f)*radius/(p.z*uProj.xy);
    vec3 d=eyePos(uv+o*.5)-p;
    float dd=dot(d,d);
    sum+=max(dot(n,d)-.012*p.z,0.)/(dd+.0001)*smoothstep(radius*radius*2.2,radius*radius*.5,dd);
  }
  color=vec4(clamp(1.-sum*radius*.22,0.,1.));
}`;
  const compositeFS = `#version 300 es
precision highp float;
in vec2 vS;uniform sampler2D uColor,uAO,uDepth;uniform vec2 uPixel;uniform vec4 uProj;uniform float uAmount;
out vec4 color;
float eyeDepth(vec2 uv){return uProj.w/(textureLod(uDepth,uv,0.).r*2.-1.-uProj.z);}
void main(){
  vec2 uv=vS*.5+.5;
  // Four bilinear taps cover the 4 x 4 block the sampling pattern repeats over; taps across a depth
  // edge are left out so the shading does not bleed round silhouettes.
  float z=eyeDepth(uv),ao=0.,total=0.;
  for(int x=0;x<2;x++)for(int y=0;y<2;y++){
    vec2 at=uv+(vec2(x,y)-.5)*uPixel*4.;
    float w=max(.02,1.-abs(eyeDepth(at)-z)/(.03*z+.05));
    ao+=w*texture(uAO,at).r;total+=w;
  }
  ao/=total;
  vec3 c=texture(uColor,uv).rgb;
  // Shade the dark end harder than highlights so sunlit walls stay clean.
  float k=mix(1.,ao,uAmount*(1.-.45*dot(c,vec3(.33))));
  color=vec4(c*mix(vec3(k),vec3(1.),vec3(.0,.03,.08)),1.);
}`;
  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
    const cache = {};
    p.u = (name) => (cache[name] ??= gl.getUniformLocation(p, name));
    return p;
  }
  const P = {
    scene: program(sceneVS, sceneFS),
    depth: program(depthVS, depthFS),
    sky: program(screenVS, skyFS),
    ao: program(screenVS, aoFS),
    composite: program(screenVS, compositeFS),
  };
  const U = { MATS: 0, TEX: 1, NRM: 2, SH0: 3, SH1: 4, PANO: 5, A: 6, B: 7, C: 8 };

  // ---------- materials and textures ----------
  const mats = new Float32Array(manifest.materials.length * 16);
  manifest.materials.forEach((m, k) => {
    // name, r, g, b, rough, metal, trans, tex, size, gain rgb, sat, uv, mask, leaf
    mats.set([m[1], m[2], m[3], m[4], m[9], m[10], m[11], m[12], m[7], m[8], m[5], m[6], m[13], m[14], m[15] || 0, 0], k * 16);
  });
  gl.activeTexture(gl.TEXTURE0 + U.MATS);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, manifest.materials.length, 0, gl.RGBA, gl.FLOAT, mats);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  const layers = Math.max(1, manifest.textures.length);
  const texSize = look.textureSize || (coarse ? 512 : 1024);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  function array(unit, format, size, fill) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(size) + 1, format, size, size, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, coarse ? 4 : 8);
    const flat = new Uint8Array(size * size * 4);
    for (let i = 0; i < flat.length; i += 4) flat.set(fill, i);
    for (let l = 0; l < layers; l++)
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, l, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, flat);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    return t;
  }
  array(U.TEX, gl.SRGB8_ALPHA8, texSize, [128, 128, 128, 255]);
  array(U.NRM, gl.RGBA8, texSize / 2, [128, 128, 255, 255]);
  let ready = 0,
    panoOn = 0;
  gl.activeTexture(gl.TEXTURE0 + U.PANO);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([200, 210, 220, 255]));
  const scratch = document.createElement("canvas");
  async function image(url) {
    const im = new Image();
    im.src = url;
    await im.decode();
    return im;
  }
  function layer(unit, index, im, size) {
    scratch.width = scratch.height = size;
    scratch.getContext("2d").drawImage(im, 0, 0, size, size);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }
  // Scans arrive after the first frame; until then every surface shows its flat material colour.
  const texturesLoaded = Promise.all([
    ...manifest.textures.map(async (t, k) => {
      if (t.n) await image(look.textures + t.n).then((im) => layer(U.NRM, k, im, texSize / 2), () => {});
      await image(look.textures + t.f).then((im) => {
        layer(U.TEX, k, im, texSize);
        ready |= 1 << k;
      }, () => {});
      changed();
    }),
    image(look.textures + "sky.jpg").then((im) => {
      gl.activeTexture(gl.TEXTURE0 + U.PANO);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      panoOn = 1;
      changed();
    }, () => {}),
  ]);

  // ---------- geometry ----------
  for (let k = 0; k < 3; k++) gl.vertexAttrib4f(4 + k, +(k === 0), +(k === 1), +(k === 2), 0);
  function buffer(target, data) {
    const b = gl.createBuffer();
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return b;
  }
  function instanced(xbo, first) {
    gl.bindBuffer(gl.ARRAY_BUFFER, xbo);
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(4 + k);
      gl.vertexAttribPointer(4 + k, 4, gl.FLOAT, false, 48, first * 48 + k * 16);
      gl.vertexAttribDivisor(4 + k, 1);
    }
  }
  function vertexArray(vbo, ibo, xbo, first) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (const [i, n, type, norm, at] of [
      [0, 3, gl.UNSIGNED_SHORT, false, 0],
      [1, 1, gl.UNSIGNED_SHORT, false, 6],
      [2, 3, gl.BYTE, true, 8],
      [3, 2, gl.UNSIGNED_SHORT, true, 12],
      [7, 1, gl.UNSIGNED_BYTE, false, 11],
    ]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, type, norm, 16, at);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    if (xbo) instanced(xbo, first);
    gl.bindVertexArray(null);
    return vao;
  }
  function parse(bytes) {
    const view = new DataView(bytes);
    if (view.getUint32(0, true) !== 0x314c5443) throw Error("Unreadable campus tile");
    const length = view.getUint32(4, true);
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, length)));
    let at = 8 + length;
    const v = new Uint8Array(bytes, at, h.nv * 16);
    at += h.nv * 16;
    const i = new Uint32Array(bytes, at, h.ni);
    at += h.ni * 4;
    return { h, v, i, x: new Float32Array(bytes, at, (h.nx || 0) * 12) };
  }
  // A mesh file becomes GPU buffers plus a list of draws: {vao, first, opaque, glass, n, q}.
  function upload(bytes, library) {
    const { h, v, i, x } = parse(bytes);
    const vbo = buffer(gl.ARRAY_BUFFER, v),
      ibo = buffer(gl.ELEMENT_ARRAY_BUFFER, i),
      xbo = x.length ? buffer(gl.ARRAY_BUFFER, x) : null;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    const mesh = { vbo, ibo, xbo, draws: [], protos: h.p || [], h, tris: 0, memory: v.byteLength + i.byteLength + x.byteLength };
    const add = (source, counts, q, inst) => {
      const [first, opaque, glass] = counts;
      if (!opaque && !glass) return;
      const vao = vertexArray(source.vbo, source.ibo, inst ? xbo : null, inst ? inst[0] : 0);
      mesh.draws.push({ vao, first, opaque, glass, n: inst ? inst[1] : 0, q });
      mesh.tris += ((opaque + glass) / 3) * (inst ? inst[1] : 1);
    };
    if (h.m) add(mesh, h.m, h.q);
    for (const p of h.p || []) {
      if (!p.x) continue;
      if (p.l === undefined) add(mesh, p.i, p.q, p.x);
      else add(library, library.protos[p.l].i, library.protos[p.l].q, p.x);
    }
    mesh.free = () => {
      for (const d of mesh.draws) gl.deleteVertexArray(d.vao);
      for (const b of [vbo, ibo, xbo]) if (b) gl.deleteBuffer(b);
      mesh.draws = [];
    };
    return mesh;
  }
  // The shell is one buffer laid out tile by tile. Ranges are re-merged whenever a tile swaps in or out.
  function uploadShell(bytes) {
    const mesh = upload(bytes, null);
    mesh.shellVao = vertexArray(mesh.vbo, mesh.ibo, null, 0);
    mesh.blobVaos = mesh.protos.map(() => vertexArray(mesh.vbo, mesh.ibo, mesh.xbo, 0));
    mesh.runs = [];
    mesh.blobRuns = mesh.protos.map(() => []);
    return mesh;
  }

  // ---------- targets ----------
  let width = 0,
    height = 0,
    post = look.ao !== 0,
    targets = null;
  function texture2D(unit, format, w, h, filter) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, filter],
      [gl.TEXTURE_MAG_FILTER, filter],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  function framebuffer(attach) {
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    attach();
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("Render target unavailable");
    return fb;
  }
  function resize() {
    const scale = Math.min(devicePixelRatio, look.pixelRatio || 1.65, 2100 / innerWidth);
    const w = Math.round(innerWidth * scale),
      h = Math.round(innerHeight * scale);
    if (w === width && h === height) return;
    canvas.width = width = w;
    canvas.height = height = h;
    if (targets) {
      for (const t of targets.textures) gl.deleteTexture(t);
      for (const r of targets.buffers) gl.deleteRenderbuffer(r);
      for (const f of [targets.scene, targets.resolve, targets.ao]) gl.deleteFramebuffer(f);
      targets = null;
    }
    if (!post) return;
    try {
      const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
      const rb = (format) => {
        const r = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, r);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
        return r;
      };
      const c = rb(gl.RGBA8),
        d = rb(gl.DEPTH_COMPONENT24);
      const colour = texture2D(U.A, gl.RGBA8, w, h, gl.LINEAR),
        depth = texture2D(U.C, gl.DEPTH_COMPONENT24, w, h, gl.NEAREST),
        ao = texture2D(U.B, gl.R8, w >> 1, h >> 1, gl.LINEAR);
      targets = {
        textures: [colour, depth, ao],
        buffers: [c, d],
        colour,
        depth,
        aoTexture: ao,
        scene: framebuffer(() => {
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d);
        }),
        resolve: framebuffer(() => {
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colour, 0);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        }),
        ao: framebuffer(() => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ao, 0)),
      };
    } catch (e) {
      console.warn("Ambient shading off: " + e.message);
      post = false;
      targets = null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ---------- sun shadows ----------
  const sun = manifest.sun,
    hs = Math.hypot(sun[0], sun[1]);
  const lx = [sun[1] / hs, -sun[0] / hs, 0],
    ly = [sun[1] * lx[2] - sun[2] * lx[1], sun[2] * lx[0] - sun[0] * lx[2], sun[0] * lx[1] - sun[1] * lx[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const shadowSize = [0, 1].map(() => look.shadowSize || (coarse ? 2048 : 4096)).map((s) =>
    Math.min(s, gl.getParameter(gl.MAX_TEXTURE_SIZE)),
  );
  const cascades = [0, 1].map((k) => {
    gl.activeTexture(gl.TEXTURE0 + U.SH0 + k);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, shadowSize[k], shadowSize[k]);
    for (const [key, v] of [
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, key, v);
    const fb = framebuffer(() => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
    });
    return { fb, size: shadowSize[k], c: [0, 0, 0], e: 1, depth: 1, key: "" };
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let sceneVersion = 0;
  const changed = () => sceneVersion++;

  const stats = { draws: 0, tris: 0, shadowDraws: 0, shadowPasses: 0 };
  let current = null;
  function bindDraw(prog, d) {
    gl.bindVertexArray(d.vao);
    gl.uniform3f(prog.u("uQO"), d.q[0], d.q[1], d.q[2]);
    gl.uniform3f(prog.u("uQS"), d.q[3], d.q[4], d.q[5]);
  }
  function drawMesh(prog, mesh, glass, count) {
    for (const d of mesh.draws) {
      const n = glass ? d.glass : d.opaque;
      if (!n) continue;
      bindDraw(prog, d);
      const first = (d.first + (glass ? d.opaque : 0)) * 4;
      if (d.n) gl.drawElementsInstanced(gl.TRIANGLES, n, gl.UNSIGNED_INT, first, d.n);
      else gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, first);
      if (count) {
        stats.draws++;
        stats.tris += (n / 3) * (d.n || 1);
      } else stats.shadowDraws++;
    }
  }
  function drawShell(prog, shell, count) {
    if (!shell) return;
    gl.bindVertexArray(shell.shellVao);
    gl.uniform3f(prog.u("uQO"), shell.h.q[0], shell.h.q[1], shell.h.q[2]);
    gl.uniform3f(prog.u("uQS"), shell.h.q[3], shell.h.q[4], shell.h.q[5]);
    for (const [first, n] of shell.runs) {
      gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, first * 4);
      if (count) (stats.draws++, (stats.tris += n / 3));
      else stats.shadowDraws++;
    }
    shell.protos.forEach((p, k) => {
      if (!shell.blobRuns[k].length) return;
      gl.bindVertexArray(shell.blobVaos[k]);
      gl.uniform3f(prog.u("uQO"), p.q[0], p.q[1], p.q[2]);
      gl.uniform3f(prog.u("uQS"), p.q[3], p.q[4], p.q[5]);
      for (const [first, n] of shell.blobRuns[k]) {
        instanced(shell.xbo, first);
        gl.drawElementsInstanced(gl.TRIANGLES, p.i[1], gl.UNSIGNED_INT, p.i[0] * 4, n);
        if (count) (stats.draws++, (stats.tris += (p.i[1] / 3) * n));
        else stats.shadowDraws++;
      }
    });
  }
  const corners = (b) => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [b[k & 1 ? 3 : 0], b[k & 2 ? 4 : 1], b[k & 4 ? 5 : 2]]);
  function inView(box, view) {
    const out = [0, 0, 0, 0, 0];
    for (const c of corners(box)) {
      const v = [c[0] - view.pos[0], c[1] - view.pos[1], c[2] - view.pos[2]];
      const d = dot(v, view.forward),
        x = dot(v, view.right),
        y = dot(v, view.up);
      if (d < view.near) out[0]++;
      if (x > d * view.ax) out[1]++;
      if (x < -d * view.ax) out[2]++;
      if (y > d * view.ay) out[3]++;
      if (y < -d * view.ay) out[4]++;
    }
    return !out.includes(8);
  }
  function shadows(view, scene) {
    // Size both cascades to the height above the ground: tight when walking, wide from the air.
    const s = Math.max(1, view.height / 12);
    const reach = Math.min(view.focus, 1500);
    [look.shadowNear * Math.min(s, 4), look.shadowFar * Math.min(s, 3.2)].forEach((extent, k) => {
      const cas = cascades[k];
      const e = Math.pow(1.25, Math.ceil(Math.log(extent) / Math.log(1.25)));
      const ahead = Math.min(reach, e * (k ? 0.6 : 0.5));
      const centre = view.pos.map((p, i) => p + view.forward[i] * ahead);
      const snap = e / 12;
      const c = [Math.round(dot(centre, lx) / snap) * snap, Math.round(dot(centre, ly) / snap) * snap, Math.round(dot(centre, sun) / 16) * 16];
      const key = [e, ...c, sceneVersion, ready].join();
      if (key === cas.key) return;
      Object.assign(cas, { key, c, e, depth: e + 260 });
      gl.bindFramebuffer(gl.FRAMEBUFFER, cas.fb);
      gl.viewport(0, 0, cas.size, cas.size);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(P.depth);
      gl.uniform1i(P.depth.u("uMats"), U.MATS);
      gl.uniform1i(P.depth.u("uTex"), U.TEX);
      gl.uniform1i(P.depth.u("uReady"), ready);
      gl.uniform3fv(P.depth.u("uSun"), sun);
      gl.uniform3fv(P.depth.u("uLx"), lx);
      gl.uniform3fv(P.depth.u("uLy"), ly);
      gl.uniform4f(P.depth.u("uCas"), c[0], c[1], c[2], e);
      gl.uniform1f(P.depth.u("uDepth"), cas.depth);
      drawShell(P.depth, scene.shell, false);
      for (const item of scene.tiles) {
        let x0 = Infinity,
          x1 = -Infinity,
          y0 = Infinity,
          y1 = -Infinity;
        for (const p of corners(item.box)) {
          const x = dot(p, lx),
            y = dot(p, ly);
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
        if (x1 < c[0] - e || x0 > c[0] + e || y1 < c[1] - e || y0 > c[1] + e) continue;
        drawMesh(P.depth, item.mesh, false, false);
      }
      stats.shadowPasses++;
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function camera(prog, view) {
    gl.uniform3fv(prog.u("uEye"), view.pos);
    gl.uniform3fv(prog.u("uF"), view.forward);
    gl.uniform3fv(prog.u("uR"), view.right);
    gl.uniform3fv(prog.u("uU"), view.up);
    const n = view.near,
      f = view.far;
    gl.uniform4f(prog.u("uProj"), view.ax, view.ay, (f + n) / (f - n), (-2 * f * n) / (f - n));
    gl.uniform3fv(prog.u("uSun"), sun);
    gl.uniform3fv(prog.u("uHaze"), look.haze);
    gl.uniform1f(prog.u("uExposure"), look.exposure);
    gl.uniform2f(prog.u("uGrade"), look.contrast, look.saturation);
  }
  const skyTurn = look.skySunU - (0.5 - Math.atan2(sun[1], sun[0]) / (2 * Math.PI));

  // scene: { shell, tiles: [{mesh, box}] }. view: pos, forward, right, up, angle, near, far, height, focus.
  function draw(view, scene) {
    resize();
    view.ay = view.angle;
    view.ax = (view.angle * width) / height;
    stats.draws = stats.tris = 0;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.1, 1);
    shadows(view, scene);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets ? targets.scene : null);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(P.scene);
    camera(P.scene, view);
    for (const [name, unit] of [
      ["uMats", U.MATS],
      ["uTex", U.TEX],
      ["uNrm", U.NRM],
      ["uSh0", U.SH0],
      ["uSh1", U.SH1],
    ])
      gl.uniform1i(P.scene.u(name), unit);
    gl.uniform1i(P.scene.u("uReady"), ready);
    gl.uniform1i(P.scene.u("uGlass"), 0);
    gl.uniform1i(P.scene.u("uCoverage"), targets ? 1 : 0);
    if (targets) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.uniform3fv(P.scene.u("uLx"), lx);
    gl.uniform3fv(P.scene.u("uLy"), ly);
    gl.uniform2f(P.scene.u("uFog"), 1 / look.hazeDistance, look.hazePower);
    gl.uniform1f(P.scene.u("uThin"), height / (2 * view.angle * look.thinPixels));
    const [a, b] = cascades;
    gl.uniform4f(P.scene.u("uCas0"), a.c[0], a.c[1], a.c[2], a.e);
    gl.uniform4f(P.scene.u("uCas1"), b.c[0], b.c[1], b.c[2], b.e);
    gl.uniform4f(P.scene.u("uCasD"), a.depth, b.depth, 1 / a.size, 1 / b.size);
    drawShell(P.scene, scene.shell, true);
    const seen = scene.tiles.filter((item) => inView(item.box, view));
    for (const item of seen) drawMesh(P.scene, item.mesh, false, true);
    gl.bindVertexArray(null);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.useProgram(P.sky);
    camera(P.sky, view);
    gl.uniform1i(P.sky.u("uPano"), U.PANO);
    gl.uniform1f(P.sky.u("uPanoOn"), panoOn);
    gl.uniform1f(P.sky.u("uTurn"), skyTurn);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(P.scene);
    gl.uniform1i(P.scene.u("uGlass"), 1);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const item of seen) drawMesh(P.scene, item.mesh, true, true);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    if (targets) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.scene);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.resolve);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.ao);
      gl.viewport(0, 0, width >> 1, height >> 1);
      gl.useProgram(P.ao);
      gl.activeTexture(gl.TEXTURE0 + U.C);
      gl.bindTexture(gl.TEXTURE_2D, targets.depth);
      gl.activeTexture(gl.TEXTURE0 + U.B);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.uniform1i(P.ao.u("uDepth"), U.C);
      const n = view.near,
        f = view.far;
      const proj = [view.ax, view.ay, (f + n) / (f - n), (-2 * f * n) / (f - n)];
      gl.uniform4fv(P.ao.u("uProj"), proj);
      gl.uniform2f(P.ao.u("uPixel"), 1 / width, 1 / height);
      gl.uniform1f(P.ao.u("uRadius"), look.aoRadius);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.useProgram(P.composite);
      gl.bindTexture(gl.TEXTURE_2D, targets.aoTexture);
      gl.activeTexture(gl.TEXTURE0 + U.A);
      gl.bindTexture(gl.TEXTURE_2D, targets.colour);
      gl.uniform1i(P.composite.u("uColor"), U.A);
      gl.uniform1i(P.composite.u("uAO"), U.B);
      gl.uniform1i(P.composite.u("uDepth"), U.C);
      gl.uniform4fv(P.composite.u("uProj"), proj);
      gl.uniform2f(P.composite.u("uPixel"), 1 / width, 1 / height);
      gl.uniform1f(P.composite.u("uAmount"), look.ao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    stats.seen = seen.length;
  }
  // Wait for the GPU, for timing a frame honestly.
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  return { gl, draw, upload, uploadShell, changed, finish, version: () => sceneVersion, stats, texturesLoaded, get post() { return !!targets; } };
}
