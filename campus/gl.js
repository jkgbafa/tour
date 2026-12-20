"use strict";
// Native WebGL2 renderer for the streamed campus. Blender coordinates: X / Y on the ground, Z up, metres.
// One vertex format everywhere (16 bytes: u16 position on a lattice, u16 material, i8 normal, u16 uv);
// materials live in a small float texture, scans and cut-out images in one texture array, so a tile is
// one draw call plus one per instanced mesh.
//
// A frame: sun shadow cascades (when they move) -> the scene into a multisampled target, tone-mapped,
// with depth stored reversed in floating point so layers centimetres apart stay apart a kilometre
// away -> resolve -> ambient shading from depth, blurred -> composite to the canvas. The lighter modes
// skip the ambient pass and resolve straight to the canvas.
function createRenderer(canvas, manifest, look) {
  const gl = canvas.getContext("webgl2", {
    antialias: false, // the scene target below is multisampled instead
    alpha: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  if (!gl) throw new Error("Enable WebGL 2 in your browser to explore the campus.");
  const coarse = matchMedia("(pointer:coarse)").matches;
  // Reversed depth needs clip space z in 0..1. Without the extension (older browsers) depth is the usual
  // 24 bits and the near plane is the only defence, so thin stacked layers can shimmer far away.
  const clip = look.reversedDepth ? gl.getExtension("EXT_clip_control") : null;
  const DEPTH = clip ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT24;
  const samples = Math.min(look.msaa, gl.getParameter(gl.MAX_SAMPLES));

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
uniform vec3 uQO,uQS,uEye;
uniform vec4 uFade;uniform int uShell;
uniform highp sampler2D uMats;
vec3 place(){vec4 l=vec4(aPos*uQS+uQO,1.);return vec3(dot(aR0,l),dot(aR1,l),dot(aR2,l));}
// Far tree shapes: none near the camera, dissolving in over the first half of the hand-over band (the
// tree itself dissolves out over the second half, so one of the two is always solid), and out again
// where the haze has taken over. Decided per tree (its origin), so a shape never tears.
float farShape(){
  if(uShell!=1)return 1.;
  float d=distance(vec3(aR0.w,aR1.w,aR2.w),uEye);
  return smoothstep(uFade.x,mix(uFade.x,uFade.y,.5),d)*(1.-smoothstep(uFade.z,uFade.w,d));
}
`;
  const SKY = `
uniform vec3 uSun,uHaze,uZenith;uniform vec3 uSkyP;uniform sampler2D uPano;
vec2 panoUV(vec3 r){return vec2(.5-atan(r.y,r.x)/6.283185+uSkyP.y,.5-asin(clamp(r.z,-1.,1.))/3.141593);}
// Harmattan daylight: a pale sky that whitens well above the horizon, a sun with a wide soft glow, and
// clouds taken from the panorama only as shapes, so their colour belongs to this sky.
vec3 skyColor(vec3 r,vec3 pano){
  float h=max(r.z,0.);
  vec3 c=mix(uHaze,uZenith,1.-exp(-h*2.6));
  float s=max(dot(r,uSun),0.);
  c+=vec3(1.,.9,.72)*(.22*pow(s,5.)+.55*pow(s,48.)+3.*pow(s,900.));
  float cloud=smoothstep(.42,.9,pano.r)*uSkyP.z*smoothstep(.0,.22,r.z);
  c=mix(c,uHaze*mix(1.02,1.2,pano.g),cloud*uSkyP.x);
  return mix(c,uHaze*vec3(.56,.57,.5),smoothstep(0.,-.3,r.z));
}`;
  const TONE = `
uniform float uExposure;uniform vec2 uGrade;
// AgX (minimal fit by B. Wrensch): highlights roll off instead of clipping, so pale paving keeps its
// texture in full sun. A little contrast and colour are added back after the curve.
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
    `uniform vec3 uF,uR,uU;uniform vec4 uProj;
out vec3 vP,vN;out vec2 vUV;flat out vec4 vM0,vM1,vM2,vM3;flat out vec2 vThin;
void main(){
  vP=place();vThin=vec2(aThin,farShape());
  vN=vec3(dot(aR0.xyz,aNorm),dot(aR1.xyz,aNorm),dot(aR2.xyz,aNorm));
  vUV=vec2(aUV.x,1.-aUV.y);
  int m=int(aMat+.5);
  vM0=texelFetch(uMats,ivec2(0,m),0);vM1=texelFetch(uMats,ivec2(1,m),0);
  vM2=texelFetch(uMats,ivec2(2,m),0);vM3=texelFetch(uMats,ivec2(3,m),0);
  vec3 v=vP-uEye;float d=dot(v,uF);
  gl_Position=vThin.y<=0.?vec4(2.,2.,2.,1.):vec4(dot(v,uR)/uProj.x,dot(v,uU)/uProj.y,uProj.z*d+uProj.w,d);
}`;
  const TAPS = look.shadowTaps >= 16 ? 4 : 2;
  const sceneFS =
    `#version 300 es
precision highp float;precision highp int;precision highp sampler2DArray;precision highp sampler2DShadow;
in vec3 vP,vN;in vec2 vUV;flat in vec4 vM0,vM1,vM2,vM3;flat in vec2 vThin;
uniform vec3 uEye,uLx,uLy,uSunC,uSkyC,uGroundC;uniform float uThin;
uniform sampler2DArray uTex,uNrm;
uniform sampler2DShadow uSh0,uSh1;
uniform vec4 uCas0,uCas1,uCasD,uFade;
uniform vec2 uFog;uniform int uReady,uGlass,uCoverage,uShell;
out vec4 color;` +
    SKY +
    TONE +
    `
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
// ${TAPS * TAPS} bilinear comparisons on a regular grid: a smooth ${TAPS + 1}-texel edge with no noise to crawl.
float pcf(sampler2DShadow m,vec3 q,float t){float s=0.;
  for(int x=0;x<${TAPS};x++)for(int y=0;y<${TAPS};y++)s+=texture(m,q+vec3((vec2(x,y)-${((TAPS - 1) / 2).toFixed(1)})*t,0.));
  return s/${(TAPS * TAPS).toFixed(1)};}
// Two sun cascades in the sun's own frame: a sharp one round the viewer and a wide one beyond it.
float sunlight(vec3 p,vec3 ng,float lift){
  float slope=1.-abs(dot(ng,uSun));
  vec3 n=dot(ng,uSun)<0.?-ng:ng;
  vec3 p1=p+n*(uCas1.w*uCasD.w*2.6+lift);
  vec3 s1=vec3(dot(p1,uLx),dot(p1,uLy),dot(p1,uSun));
  vec3 b=vec3((s1.xy-uCas1.xy)/uCas1.w,-(s1.z-uCas1.z)/uCasD.y);
  float eb=max(abs(b.x),abs(b.y)),far=1.;
  if(eb<1.&&abs(b.z)<1.){
    vec3 q=b*.5+.5;q.z-=uCas1.w*uCasD.w*(.6+1.8*slope)/uCasD.y;
    far=mix(pcf(uSh1,q,uCasD.w),1.,smoothstep(.86,1.,eb));
  }
  vec3 p0=p+n*(uCas0.w*uCasD.z*2.4+lift);
  vec3 s0=vec3(dot(p0,uLx),dot(p0,uLy),dot(p0,uSun));
  vec3 a=vec3((s0.xy-uCas0.xy)/uCas0.w,-(s0.z-uCas0.z)/uCasD.x);
  float ea=max(abs(a.x),abs(a.y));
  if(ea>=1.||abs(a.z)>=1.)return far;
  vec3 q=a*.5+.5;q.z-=uCas0.w*uCasD.z*(.5+1.6*slope)/uCasD.x;
  return mix(pcf(uSh0,q,uCasD.z),far,smoothstep(.8,1.,ea));
}
vec3 reflection(vec3 r,float rough){
  return skyColor(r,textureLod(uPano,panoUV(r),1.5+rough*7.).rgb);
}
void main(){
  vec3 ng=normalize(vN);if(!gl_FrontFacing)ng=-ng;
  vec3 n=ng,v=uEye-vP;float dist=length(v);v/=dist;
  vec3 albedo=vM0.rgb;float rough=vM0.a,metal=vM2.z,cutout=vM3.y,alpha=1.;
  int layer=int(vM2.x),uvLayer=int(vM3.x),flags=int(vM3.z),relief=int(vM3.w);bool leaf=(flags&1)==1;
  // Parts thinner than a pixel (roof ribs, rails, joints) shimmer: dissolve them before that.
  if(vThin.x>0.){float reach=vThin.x*.01*uThin;alpha=clamp((reach-dist)/(.4*reach),0.,1.);}
  // Trees hand over to their far shapes across a band of distance instead of popping.
  if(leaf)alpha*=uShell==1?vThin.y:1.-smoothstep(mix(uFade.x,uFade.y,.5),uFade.y,dist);
  if(uvLayer>=0&&(uReady>>uvLayer&1)==1){
    vec4 t=texture(uTex,vec3(vUV,float(uvLayer)));
    albedo=t.rgb;
    if(cutout>0.){
      if((flags&2)==2&&!gl_FrontFacing)discard;
      // Cut-outs: a crisp edge up close, multisample coverage (not all-or-nothing) far away.
      alpha*=clamp((t.a-cutout)/max(fwidth(t.a),.02)+.5,0.,1.);
    }
  }
  if(alpha<(uCoverage==1?.06:.5))discard;
  // Box projection in world metres, as in the Blender materials. Pick the plane before taking
  // derivatives so the seam between two planes does not select a blurry mip.
  vec3 a=abs(ng),dx=dFdx(vP),dy=dFdy(vP);
  vec2 st,sx,sy;vec3 tu,tv;
  if(a.z>.64){st=vP.xy;sx=dx.xy;sy=dy.xy;tu=vec3(1,0,0);tv=vec3(0,1,0);}
  else if(a.x>a.y){st=vP.yz;sx=dx.yz;sy=dy.yz;tu=vec3(0,1,0);tv=vec3(0,0,1);}
  else{st=vP.xz;sx=dx.xz;sy=dy.xz;tu=vec3(1,0,0);tv=vec3(0,0,1);}
  float cavity=1.;
  if(layer>=0&&(uReady>>layer&1)==1){
    float k=1./vM2.y;vec3 uvw=vec3(st*k,float(layer));
    vec3 t=textureGrad(uTex,uvw,sx*k,sy*k).rgb;
    // Far away a tiling scan turns into a visible grid: fade to a second, larger repeat.
    vec3 wide=textureGrad(uTex,vec3(st*k*.23+.37,float(layer)),sx*k*.23,sy*k*.23).rgb;
    t=mix(t,sqrt(t*wide)*1.02,smoothstep(50.,220.,dist)*.6);
    t=mix(vec3(dot(t,vec3(.2126,.7152,.0722))),t,vM1.a)*vM1.rgb;
    albedo=t*(.9+.2*(.6*noise(st*.33)+.4*noise(st*1.7+7.)));
    if(relief>=0){
      // The scan's own relief: it turns the normal and darkens what sits down in the joints.
      vec2 r=textureGrad(uNrm,vec3(st*k,float(relief)),sx*k,sy*k).rg*2.-1.;
      float near=1.-smoothstep(60.,180.,dist);
      n=normalize(n+(tu*r.x+tv*r.y)*1.25*near);
      cavity=1.-.55*near*smoothstep(.05,.6,length(r));
    }
  }else if(!leaf&&uvLayer<0&&vM2.w<.5)albedo*=.94+.1*noise(st*.6);
  if(leaf)n=normalize(mix(n,vec3(0,0,1),cutout>0.?.6:.18));
  float ndl=dot(n,uSun);
  // Canopy clumps are coarse smooth-shaded balls: lift the lookup so facets do not shadow themselves.
  float lit=sunlight(vP,ng,leaf?(cutout>0.?.7:2.5):0.);
  // Leaves pass light: wrap the sun term and keep some glow on the far side.
  float direct=leaf?max((ndl+.55)/1.55,0.)*mix(.5,1.,lit):max(ndl,0.)*lit;
  vec3 sky=mix(uGroundC,uSkyC,.5+.5*n.z);
  // Warm light thrown back up by sunlit ground onto walls and soffits.
  sky+=uGroundC*.55*(1.-abs(n.z))*mix(.35,1.,lit);
  if(leaf)sky*=mix(.6,1.,smoothstep(-.2,.9,ng.z));
  sky*=cavity;
  // Glazing reflects from two surfaces; everything else non-metallic is an ordinary dielectric.
  bool glazing=metal<.5&&rough<.2;
  vec3 f0=mix(vec3(glazing?.08:.04),albedo,metal);
  vec3 h=normalize(uSun+v);float nh=max(dot(n,h),0.),nv=max(dot(n,v),.001);
  float al=max(rough*rough,.02),d=nh*nh*(al*al-1.)+1.;
  vec3 fres=f0+(1.-f0)*pow(1.-max(dot(h,v),0.),5.);
  vec3 spec=fres*min(al*al/(3.1416*d*d),40.)*.25*max(ndl,0.)*lit*uSunC;
  vec3 mirror=reflection(reflect(-v,n),rough);
  vec3 env=mirror*(f0+(max(vec3(1.-rough),f0)-f0)*pow(1.-nv,5.))*(1.-rough)*(1.-rough)*cavity;
  vec3 c=albedo*(1.-metal)*(uSunC*direct*mix(1.,cavity,.5)+sky)+spec+(leaf?vec3(0.):env);
  if(uGlass==1){
    float fr=.08+.92*pow(1.-nv,5.);
    c=mix(albedo*.12*(uSkyC+uSunC*.2),mirror,fr)+spec*3.;
    alpha=mix(.42,.95,fr);
  }
  float fog=1.-exp(-pow(dist*uFog.x,uFog.y));
  color=vec4(tone(mix(c,uHaze,fog)),alpha);
}`;
  const depthVS =
    COMMON +
    `uniform vec3 uSun,uLx,uLy;uniform vec4 uCas;uniform float uDepth;
out vec2 vUV;out float vFar;flat out vec2 vCut;
void main(){
  vec3 p=place();vUV=vec2(aUV.x,1.-aUV.y);
  vec4 m=texelFetch(uMats,ivec2(3,int(aMat+.5)),0);
  vCut=m.xy;
  // Trees keep casting their own shadow until their far shape has fully taken over.
  vFar=(int(m.z)&1)==1&&uShell!=1?distance(p,uEye):0.;
  gl_Position=farShape()<=.5?vec4(2.,2.,2.,1.):vec4((dot(p,uLx)-uCas.x)/uCas.w,(dot(p,uLy)-uCas.y)/uCas.w,-(dot(p,uSun)-uCas.z)/uDepth,1.);
}`;
  const depthFS = `#version 300 es
precision highp float;precision highp int;precision highp sampler2DArray;
in vec2 vUV;in float vFar;flat in vec2 vCut;uniform sampler2DArray uTex;uniform int uReady;uniform vec4 uFade;
void main(){
  if(vFar>uFade.y)discard;
  int l=int(vCut.x);if(vCut.y>0.&&l>=0&&(uReady>>l&1)==1&&texture(uTex,vec3(vUV,vCut.x)).a<vCut.y)discard;
}`;
  const screenVS = `#version 300 es
out vec2 vS;
void main(){vS=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(vS,0.,1.);}`;
  const skyFS =
    `#version 300 es
precision highp float;
in vec2 vS;uniform vec3 uF,uR,uU;uniform vec4 uProj;
out vec4 color;` +
    SKY +
    TONE +
    `
void main(){
  vec3 r=normalize(uF+uR*vS.x*uProj.x+uU*vS.y*uProj.y);
  // Longitude wraps across the sky: keep mip selection continuous at the seam.
  vec2 uv=panoUV(r),gx=dFdx(uv),gy=dFdy(uv);gx.x-=round(gx.x);gy.x-=round(gy.x);
  vec3 c=tone(skyColor(r,textureGrad(uPano,uv,gx,gy).rgb));
  // The sky is one long gradient: break up the 8-bit steps.
  color=vec4(c+(fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)/255.,1.);
}`;
  // Ambient shading from the resolved depth buffer, at half size: how much of the sky each point can
  // see, measured against its neighbours. A separable depth-aware blur then removes the sampling grain.
  const DEPTHFN = `uniform sampler2D uDepth;uniform vec3 uZ;
float eyeDepth(vec2 uv){return uZ.x/max(textureLod(uDepth,uv,0.).r*uZ.y+uZ.z,1e-7);}`;
  const aoFS =
    `#version 300 es
precision highp float;
in vec2 vS;uniform vec2 uAp,uPixel;uniform float uRadius;
out vec4 color;
` +
    DEPTHFN +
    `
vec3 eyePos(vec2 uv){float d=eyeDepth(uv);return vec3((uv*2.-1.)*uAp*d,d);}
void main(){
  // This pass is half size: land on a full-size depth texel so the neighbours below are exact.
  vec2 uv=(floor((vS*.5+.5)/uPixel)+.5)*uPixel;
  vec3 p=eyePos(uv);
  if(p.z>900.){color=vec4(1.);return;}
  // Pick the smaller depth step on each axis so the normal survives silhouette edges.
  vec3 l=p-eyePos(uv-vec2(uPixel.x,0.)),r=eyePos(uv+vec2(uPixel.x,0.))-p;
  vec3 b=p-eyePos(uv-vec2(0.,uPixel.y)),t=eyePos(uv+vec2(0.,uPixel.y))-p;
  vec3 n=normalize(cross(abs(l.z)<abs(r.z)?l:r,abs(b.z)<abs(t.z)?b:t));
  if(n.z>0.)n=-n;
  float radius=uRadius*clamp(p.z*.06,.3,5.);
  float spin=6.2832*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  float sum=0.;
  for(int i=0;i<16;i++){
    float f=(float(i)+.5)/16.,ang=spin+f*19.4;
    vec2 o=vec2(cos(ang),sin(ang))*sqrt(f)*radius/(p.z*uAp);
    vec3 d=eyePos(uv+o*.5)-p;
    float dd=dot(d,d);
    sum+=max(dot(n,d)-.004*p.z-.01,0.)/(dd+.0001)*smoothstep(radius*radius*2.2,radius*radius*.5,dd);
  }
  color=vec4(clamp(1.-sum*radius*.17,0.,1.));
}`;
  const blurFS =
    `#version 300 es
precision highp float;
in vec2 vS;uniform sampler2D uAO;uniform vec2 uStep;
out vec4 color;
` +
    DEPTHFN +
    `
void main(){
  vec2 uv=vS*.5+.5;
  float z=eyeDepth(uv),sum=0.,total=0.;
  for(int i=-3;i<=3;i++){
    vec2 at=uv+uStep*float(i);
    float w=(1.-abs(float(i))*.22)*max(0.,1.-abs(eyeDepth(at)-z)/(.02*z+.03));
    sum+=w*texture(uAO,at).r;total+=w;
  }
  color=vec4(total>0.?sum/total:1.);
}`;
  const compositeFS =
    `#version 300 es
precision highp float;
in vec2 vS;uniform sampler2D uColor,uAO;uniform vec2 uPixel;uniform float uAmount;
out vec4 color;
` +
    DEPTHFN +
    `
void main(){
  vec2 uv=vS*.5+.5;
  // Upsample the half-size shading without letting it bleed across silhouettes.
  float z=eyeDepth(uv),ao=0.,total=0.;
  for(int x=0;x<2;x++)for(int y=0;y<2;y++){
    vec2 at=uv+(vec2(x,y)-.5)*uPixel*2.;
    float w=max(.01,1.-abs(eyeDepth(at)-z)/(.02*z+.03));
    ao+=w*texture(uAO,at).r;total+=w;
  }
  ao/=total;
  vec3 c=texture(uColor,uv).rgb;
  // Sun-lit surfaces keep most of their brightness; shade and creases take the full effect.
  float k=mix(1.,ao,uAmount*(1.-.5*dot(c,vec3(.33))));
  c*=mix(vec3(k),vec3(1.),vec3(0.,.04,.1));
  color=vec4(c+(fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)/255.,1.);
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
    blur: program(screenVS, blurFS),
    composite: program(screenVS, compositeFS),
  };
  const U = { MATS: 0, TEX: 1, NRM: 2, SH0: 3, SH1: 4, PANO: 5, A: 6, B: 7, C: 8 };

  // ---------- materials and textures ----------
  const mats = new Float32Array(manifest.materials.length * 16);
  manifest.materials.forEach((m, k) => {
    // name, r, g, b, rough, metal, trans, tex, size, gain rgb, sat, uv, cutout, flags, normal layer
    mats.set([m[1], m[2], m[3], m[4], m[9], m[10], m[11], m[12], m[7], m[8], m[5], m[6], m[13], m[14], m[15], look.relief ? m[16] : -1], k * 16);
  });
  gl.activeTexture(gl.TEXTURE0 + U.MATS);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, manifest.materials.length, 0, gl.RGBA, gl.FLOAT, mats);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  const texSize = look.textureSize || (coarse ? 512 : 1024);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  function array(unit, format, size, layers, fill) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture());
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(size) + 1, format, size, size, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, coarse ? 4 : 8);
    const flat = new Uint8Array(size * size * 4);
    for (let i = 0; i < flat.length; i += 4) flat.set(fill, i);
    for (let l = 0; l < layers; l++) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, l, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, flat);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }
  const reliefs = look.relief ? manifest.normals : [];
  array(U.TEX, gl.SRGB8_ALPHA8, texSize, Math.max(1, manifest.textures.length), [128, 128, 128, 255]);
  array(U.NRM, gl.RGBA8, reliefs.length ? texSize : 4, Math.max(1, reliefs.length), [128, 128, 255, 255]);
  let ready = 0,
    panoOn = 0;
  gl.activeTexture(gl.TEXTURE0 + U.PANO);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([60, 90, 140, 255]));
  const scratch = document.createElement("canvas");
  const pen = scratch.getContext("2d", { willReadFrequently: true });
  async function image(url) {
    const im = new Image();
    im.src = url;
    await im.decode();
    return im;
  }
  function pixels(im, size) {
    scratch.width = scratch.height = size;
    pen.drawImage(im, 0, 0, size, size);
    return pen.getImageData(0, 0, size, size).data;
  }
  function layer(unit, index, data, size) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }
  // Scans arrive after the first frame; until then every surface shows its flat material colour.
  const texturesLoaded = Promise.all([
    ...manifest.textures.map(async (t, k) => {
      try {
        const [colour, alpha] = await Promise.all([image(look.textures + t.f), t.a ? image(look.textures + t.a) : null]);
        const data = pixels(colour, texSize);
        if (alpha) {
          // A cut-out: alpha comes from its own grey image. Texels outside the shape, and the specks of
          // black background some masks let through, take the mean colour of those inside, so neither
          // they nor the smaller mip levels put dark fringes and dots into the leaves.
          const mask = pixels(alpha, texSize).slice();
          const mean = [0, 0, 0];
          let n = 0;
          const black = (i) => data[i] + data[i + 1] + data[i + 2] < 36; // atlas background showing inside the mask
          for (let i = 0; i < data.length; i += 4) {
            data[i + 3] = mask[i];
            if (mask[i] > 127 && !black(i)) (n++, (mean[0] += data[i]), (mean[1] += data[i + 1]), (mean[2] += data[i + 2]));
          }
          for (let i = 0; i < data.length; i += 4) if (mask[i] < 40 || black(i)) for (let c = 0; c < 3; c++) data[i + c] = mean[c] / Math.max(1, n);
        }
        layer(U.TEX, k, data, texSize);
        ready |= 1 << k;
        changed();
      } catch (e) {
        console.warn("Texture missing: " + t.f);
      }
    }),
    ...reliefs.map((t, k) => image(look.textures + t.f).then((im) => (layer(U.NRM, k, pixels(im, texSize), texSize), changed()), () => {})),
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
  // The shell is one buffer laid out tile by tile, in blocks that each have their own lattice. The
  // streamer keeps `runs` ([first index, count, block]) and `shapeRuns` (per far tree shape) up to date.
  function uploadShell(bytes) {
    const mesh = upload(bytes, null);
    mesh.shellVao = vertexArray(mesh.vbo, mesh.ibo, null, 0);
    mesh.shapeVaos = mesh.protos.map(() => (mesh.xbo ? vertexArray(mesh.vbo, mesh.ibo, mesh.xbo, 0) : null));
    mesh.runs = [];
    mesh.shapeRuns = mesh.protos.map(() => []);
    return mesh;
  }

  // ---------- targets ----------
  let width = 0,
    height = 0,
    targets = null;
  const wantAO = look.ao > 0;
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
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("This browser cannot create the render targets the campus needs.");
    return fb;
  }
  let ratio = 0; // set by quality(): how many canvas pixels per CSS pixel
  function resize() {
    // On an ordinary-density screen render larger than the window and let the browser scale it down:
    // with the multisampling that is what takes the stair-steps off roof edges and pikes.
    const scale = Math.min(Math.max(devicePixelRatio, look.minPixelRatio), look.pixelRatio, 2800 / innerWidth) * ratio;
    const w = Math.round(innerWidth * scale),
      h = Math.round(innerHeight * scale);
    if (w === width && h === height) return;
    canvas.width = width = w;
    canvas.height = height = h;
    if (targets) {
      for (const t of targets.textures) gl.deleteTexture(t);
      for (const r of targets.buffers) gl.deleteRenderbuffer(r);
      for (const f of targets.frames) gl.deleteFramebuffer(f);
    }
    const rb = (format) => {
      const r = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      if (samples > 1) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
      else gl.renderbufferStorage(gl.RENDERBUFFER, format, w, h);
      return r;
    };
    const c = rb(gl.RGBA8),
      d = rb(DEPTH);
    targets = { textures: [], buffers: [c, d] };
    targets.scene = framebuffer(() => {
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d);
    });
    // The samples are resolved into a texture first: a multisampled target cannot be copied straight to
    // the canvas (its format differs), and the ambient pass needs the depth as a texture anyway.
    const colour = texture2D(U.A, gl.RGBA8, w, h, gl.LINEAR),
      depth = wantAO ? texture2D(U.C, DEPTH, w, h, gl.NEAREST) : null,
      ao = wantAO ? [0, 1].map(() => texture2D(U.B, gl.R8, w >> 1, h >> 1, gl.LINEAR)) : [];
    Object.assign(targets, { colour, depth, aoTexture: ao, textures: [colour, depth, ...ao].filter(Boolean) });
    targets.resolve = framebuffer(() => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colour, 0);
      if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    });
    targets.ao = ao.map((t) => framebuffer(() => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)));
    targets.frames = [targets.scene, targets.resolve, ...targets.ao];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  // 1 = full size. The page lowers it if frames run slow (see app.js); the next draw resizes the targets.
  function quality(value) {
    ratio = value;
  }
  quality(1);

  // ---------- sun shadows ----------
  const sun = manifest.sun,
    hs = Math.hypot(sun[0], sun[1]);
  const lx = [sun[1] / hs, -sun[0] / hs, 0],
    ly = [sun[1] * lx[2] - sun[2] * lx[1], sun[2] * lx[0] - sun[0] * lx[2], sun[0] * lx[1] - sun[1] * lx[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const shadowSize = Math.min(look.shadowSize || (coarse ? 2048 : 4096), gl.getParameter(gl.MAX_TEXTURE_SIZE));
  const cascades = [0, 1].map((k) => {
    gl.activeTexture(gl.TEXTURE0 + U.SH0 + k);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, shadowSize, shadowSize);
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
    return { fb, size: shadowSize, c: [0, 0, 0], e: 1, depth: 1, key: "" };
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let sceneVersion = 0;
  const changed = () => sceneVersion++;

  const stats = { draws: 0, tris: 0, shadowDraws: 0, shadowPasses: 0 };
  const lattice = (prog, q) => {
    gl.uniform3f(prog.u("uQO"), q[0], q[1], q[2]);
    gl.uniform3f(prog.u("uQS"), q[3], q[4], q[5]);
  };
  function drawMesh(prog, mesh, glass, count) {
    for (const d of mesh.draws) {
      const n = glass ? d.glass : d.opaque;
      if (!n) continue;
      gl.bindVertexArray(d.vao);
      lattice(prog, d.q);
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
    for (const [first, n, block] of shell.runs) {
      lattice(prog, shell.h.r[block]);
      gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, first * 4);
      if (count) (stats.draws++, (stats.tris += n / 3));
      else stats.shadowDraws++;
    }
    gl.uniform1i(prog.u("uShell"), 1);
    shell.protos.forEach((p, k) => {
      if (!shell.shapeRuns[k].length) return;
      gl.bindVertexArray(shell.shapeVaos[k]);
      lattice(prog, p.q);
      for (const [first, n] of shell.shapeRuns[k]) {
        instanced(shell.xbo, first);
        gl.drawElementsInstanced(gl.TRIANGLES, p.i[1], gl.UNSIGNED_INT, p.i[0] * 4, n);
        if (count) (stats.draws++, (stats.tris += (p.i[1] / 3) * n));
        else stats.shadowDraws++;
      }
    });
    gl.uniform1i(prog.u("uShell"), 0);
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
      // Move the cascade in whole texels (and only every 1/12 of its width), so shadow edges do not
      // crawl as the camera turns or walks.
      const snap = ((2 * e) / cas.size) * Math.round(cas.size / 24);
      const c = [Math.round(dot(centre, lx) / snap) * snap, Math.round(dot(centre, ly) / snap) * snap, Math.round(dot(centre, sun) / 16) * 16];
      const key = [e, ...c, sceneVersion, ready, scene.fade[1]].join();
      if (key === cas.key) return;
      Object.assign(cas, { key, c, e, depth: e + 260 });
      gl.bindFramebuffer(gl.FRAMEBUFFER, cas.fb);
      gl.viewport(0, 0, cas.size, cas.size);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(P.depth);
      gl.uniform1i(P.depth.u("uMats"), U.MATS);
      gl.uniform1i(P.depth.u("uTex"), U.TEX);
      gl.uniform1i(P.depth.u("uReady"), ready);
      gl.uniform1i(P.depth.u("uShell"), 0);
      gl.uniform3fv(P.depth.u("uEye"), view.pos);
      gl.uniform4fv(P.depth.u("uFade"), scene.fade);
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
  const skyTurn = look.skySunU - (0.5 - Math.atan2(sun[1], sun[0]) / (2 * Math.PI));
  function camera(prog, view) {
    gl.uniform3fv(prog.u("uEye"), view.pos);
    gl.uniform3fv(prog.u("uF"), view.forward);
    gl.uniform3fv(prog.u("uR"), view.right);
    gl.uniform3fv(prog.u("uU"), view.up);
    const n = view.near,
      f = view.far;
    // Reversed: depth = near / distance, with no far plane. Otherwise the usual -1..1 mapping.
    if (clip) gl.uniform4f(prog.u("uProj"), view.ax, view.ay, 0, n);
    else gl.uniform4f(prog.u("uProj"), view.ax, view.ay, (f + n) / (f - n), (-2 * f * n) / (f - n));
    gl.uniform3fv(prog.u("uSun"), sun);
    gl.uniform3fv(prog.u("uHaze"), look.haze);
    gl.uniform3fv(prog.u("uZenith"), look.zenith);
    gl.uniform3f(prog.u("uSkyP"), panoOn, skyTurn, look.clouds);
    gl.uniform1i(prog.u("uPano"), U.PANO);
    gl.uniform1f(prog.u("uExposure"), look.exposure);
    gl.uniform2f(prog.u("uGrade"), look.contrast, look.saturation);
  }

  // scene: { shell, tiles: [{mesh, box}], fade }. view: pos, forward, right, up, angle, near, far, height, focus.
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
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.scene);
    gl.viewport(0, 0, width, height);
    if (clip) {
      clip.clipControlEXT(clip.LOWER_LEFT_EXT, clip.ZERO_TO_ONE_EXT);
      gl.depthFunc(gl.GEQUAL);
      gl.clearDepth(0);
    }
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
    gl.uniform1i(P.scene.u("uShell"), 0);
    gl.uniform1i(P.scene.u("uCoverage"), samples > 1 ? 1 : 0);
    if (samples > 1) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.uniform3fv(P.scene.u("uLx"), lx);
    gl.uniform3fv(P.scene.u("uLy"), ly);
    gl.uniform3fv(P.scene.u("uSunC"), look.sun);
    gl.uniform3fv(P.scene.u("uSkyC"), look.sky);
    gl.uniform3fv(P.scene.u("uGroundC"), look.ground);
    gl.uniform4fv(P.scene.u("uFade"), scene.fade);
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
    if (!clip) gl.depthRange(1, 1); // the sky triangle sits at z = 0: the far plane only when reversed
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthRange(0, 1);
    gl.useProgram(P.scene);
    gl.uniform1i(P.scene.u("uGlass"), 1);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const item of seen) drawMesh(P.scene, item.mesh, true, true);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    if (clip) {
      clip.clipControlEXT(clip.LOWER_LEFT_EXT, clip.NEGATIVE_ONE_TO_ONE_EXT);
      gl.clearDepth(1);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.scene);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.resolve);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT | (wantAO ? gl.DEPTH_BUFFER_BIT : 0), gl.NEAREST);
    if (!wantAO) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.resolve);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    } else {
      const n = view.near,
        f = view.far;
      // Distance from a stored depth: z[0] / (depth * z[1] + z[2]), written so the divisor is positive.
      const z = clip ? [n, 1, 0] : [(2 * f * n) / (f - n), -2, 1 + (f + n) / (f - n)];
      const pass = (prog, target, w, h, source) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, w, h);
        gl.useProgram(prog);
        gl.activeTexture(gl.TEXTURE0 + U.C);
        gl.bindTexture(gl.TEXTURE_2D, targets.depth);
        gl.activeTexture(gl.TEXTURE0 + U.B);
        gl.bindTexture(gl.TEXTURE_2D, source);
        gl.uniform1i(prog.u("uDepth"), U.C);
        gl.uniform1i(prog.u("uAO"), U.B);
        gl.uniform3fv(prog.u("uZ"), z);
      };
      const [w2, h2] = [width >> 1, height >> 1];
      pass(P.ao, targets.ao[0], w2, h2, null);
      gl.uniform2f(P.ao.u("uAp"), view.ax, view.ay);
      gl.uniform2f(P.ao.u("uPixel"), 1 / width, 1 / height);
      gl.uniform1f(P.ao.u("uRadius"), look.aoRadius);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pass(P.blur, targets.ao[1], w2, h2, targets.aoTexture[0]);
      gl.uniform2f(P.blur.u("uStep"), 1 / w2, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pass(P.blur, targets.ao[0], w2, h2, targets.aoTexture[1]);
      gl.uniform2f(P.blur.u("uStep"), 0, 1 / h2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pass(P.composite, null, width, height, targets.aoTexture[0]);
      gl.activeTexture(gl.TEXTURE0 + U.A);
      gl.bindTexture(gl.TEXTURE_2D, targets.colour);
      gl.uniform1i(P.composite.u("uColor"), U.A);
      gl.uniform2f(P.composite.u("uPixel"), 1 / width, 1 / height);
      gl.uniform1f(P.composite.u("uAmount"), look.ao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0 + U.B);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    stats.seen = seen.length;
  }
  // Wait for the GPU, for timing a frame honestly.
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  // The picture as bytes, for the flicker check.
  const read = () => {
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return { data, width, height };
  };
  return { gl, draw, upload, uploadShell, changed, finish, read, quality, version: () => sceneVersion, stats, texturesLoaded, reversed: !!clip, samples };
}
