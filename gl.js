// Blender coordinates throughout. X / Y on the ground, Z in metres above the court.
async function renderer(canvas) {
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  if (!gl)
    throw new Error("Enable WebGL 2 in your browser to fly through the site.");
  const unpack = (encoded) =>
    new Response(
      new Blob([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))])
        .stream()
        .pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer();
  const data = await unpack(packed);
  const vertex = `#version 300 es
 precision highp float;
 layout(location=0) in vec3 pos;
 layout(location=1) in vec4 color;
 layout(location=2) in vec3 norm;
 layout(location=3) in float material;
 layout(location=4) in vec4 place;
 layout(location=5) in float yaw;
 layout(location=6) in vec2 chart;
 out highp vec2 lightUV;
 uniform vec3 eye,forward,right,up;
 uniform vec2 aperture,localCentre;
 uniform highp int pass;
 out vec3 p,normal,albedo,shadow;
 flat out int kind,id;
 vec3 lightSpace(vec3 v){
   vec3 light=normalize(vec3(.74,-.52,1.0));
   vec3 x=normalize(cross(light,vec3(0.,0.,1.)));
   vec3 y=cross(x,light);
   vec3 offset=v-vec3(25.,4.,3.);
   return vec3(dot(offset,x)/86.,dot(offset,y)/86.,-dot(offset,light)/150.);
 }
 void main(){
   p=pos;normal=norm;lightUV=chart+.5;
   if(place.w>0.){
     mat2 spin=mat2(cos(yaw),sin(yaw),-sin(yaw),cos(yaw));
     p.xy=spin*p.xy;p=p*place.w+place.xyz;if(material<22.5)normal.xy=spin*normal.xy;
   }
   albedo=color.rgb/255.;kind=int(material+.1);id=int(color.a+.1);
   shadow=lightSpace(p);
   if(pass==3){gl_Position=vec4((shadow.xy*86.-localCentre)/12.,shadow.z,1.);return;}
   if(pass==1){gl_Position=vec4(shadow,1.);return;}
   vec3 v=p-eye;float d=dot(v,forward);
   // Keep precision for thin roof and wall details at aerial distances.
   float nearClip=clamp((eye.z-24.)*.04,.16,1.);
   gl_Position=vec4(dot(v,right)/aperture.x,dot(v,up)/aperture.y,d+2.*nearClip*(d-750.)/(750.-nearClip),d);
 }`;
  const frag = `#version 300 es
 precision highp float;
 precision highp sampler2DShadow;
 in vec3 p,normal,albedo,shadow;
 in highp vec2 lightUV;
 flat in highp int kind,id;
 uniform highp int pass;
 uniform vec3 eye;
 uniform sampler2DShadow shade,nearShade;
 uniform vec2 localCentre;
 uniform sampler2D tiles,plaster,stone,wood,grass,foliage,stoneN,tilesN,leafmask;
 uniform highp sampler2D ambientMap;
 uniform sampler2D courtyard;
 uniform vec2 viewportSize;
 uniform float mirrorY;
 uniform sampler2D sand,walnut,plasterN;
 out vec4 outputColor;
 float shadowFilter(highp sampler2DShadow map, vec3 q, float size){
    float sum=0.;
    for(int x=-1;x<2;++x)for(int y=-1;y<2;++y)
      sum+=texture(map,q+vec3(vec2(x,y)*size,0.));
    return sum/9.;
 }
 float lightAt(vec3 n,vec3 l){
    vec3 q=.5+.5*shadow;
    if(any(lessThan(q,vec3(.003)))||any(greaterThan(q,vec3(.997))))return .92;
    float slope=1.-abs(dot(n,l));
    vec3 close=vec3(.5+(shadow.xy*86.-localCentre)/24.,q.z-.000045-.000107*slope);
    float weight=1.-smoothstep(6.,10.,length(eye-p));
    if(weight>.999)return shadowFilter(nearShade,close,.00047);
    q.z-=.00020+.00030*slope;
    float farLight=shadowFilter(shade,q,.00031);
    if(weight<.001)return farLight;
    return mix(farLight,shadowFilter(nearShade,close,.00047),weight);
 }
 void main(){
   if(pass==1||pass==3)return;
   if(pass==4 && p.z<.04)discard;
   if(pass==5 && (p.y-mirrorY)*(eye.y-mirrorY)>=0.)discard;
   if(pass==6){
     // Only the near surface of the sealed pane contributes a reflection.
     vec3 ray=normalize(eye-p);
     if(abs(normal.y)<.9 || dot(ray,normal)<0.) discard;
     float fresnel=pow(1.-abs(ray.y),4.);
     vec3 reflection=textureLod(courtyard,gl_FragCoord.xy/viewportSize,0.28).rgb;
     if(abs(p.y-mirrorY)>.1)reflection=vec3(.64,.77,.85);
     float outside=step(0.,(eye.y-p.y)*(p.y>20.?-1.:1.));
     vec3 tint=vec3(.57,.71,.77);
     float light=mix(.19,.42,outside);
     outputColor=vec4(mix(tint,reflection,.82),light+.4*fresnel);
     return;
   }
   // The reference sheets use the east elevation. Their separate UV islands
   // preserve the physical door recess and exclude every other view on the sheet.
   if(pass==7){
      vec4 art=texture(courtyard,lightUV);
      float light=lightAt(vec3(1,0,0),normalize(vec3(.74,-.52,1.)));
      outputColor=vec4(art.rgb*(.77+.23*light),art.a);
      return;
   }
   if(pass==2){
     float depth=round(min(65535.,256./gl_FragCoord.w));
     outputColor=vec4(float(id),floor(depth/256.),mod(depth,256.),255.)/255.;
     return;
   }
   if(kind==23){
     if(texture(leafmask,normal.xy).r<.34) discard;
     vec3 green=texture(foliage,normal.xy).rgb*vec3(.79,.86,.58);
     outputColor=vec4(mix(green*(.38+.43*normal.z+.43*lightAt(vec3(0,0,1),vec3(0,0,1))),vec3(.82,.858,.87),1.-exp(-pow(length(eye-p)*.00225,2.5))),1.);
     return;
   }
   vec3 n=normalize(normal),v=eye-p,l=normalize(vec3(.74,-.52,1.));
   if(dot(n,v)<0.)n=-n;
   vec3 a=abs(n); vec2 st=a.z>.64?p.xy:(a.x>a.y?p.yz:p.xz);
   vec3 c=albedo;
   float ao=texture(ambientMap,lightUV/vec2(textureSize(ambientMap,0))).r;
   vec3 tangent=a.z>.64||a.x<a.y ? vec3(1,0,0) : vec3(0,1,0);
   vec3 vertical=a.z>.64 ? vec3(0,1,0) : vec3(0,0,1);
   float gloss=.0;
   if(kind==1||kind==2||kind==12||kind==16){
     // Fine mineral aggregate and broad float marks at independent scales.
     vec3 grain=texture(sand,st/2.8).rgb;
     float cloud=texture(plaster,st/5.3).g-.69;
     c*=1.+(grain-vec3(.876,.727,.543))*1.20+cloud*.88;
     vec2 relief=texture(plasterN,st/2.15).rg-.5;
     n=normalize(n+.48*(tangent*relief.x+vertical*relief.y));
     if(a.z<.4){
       float foot=1.-smoothstep(.12,.56,p.z+cloud*.76+grain.g*.11);
       c*=mix(vec3(1),vec3(.84,.79,.73),foot);
     }
     gloss=.018;
   }else if(kind==5||kind==7){
     vec3 clay=texture(tiles,st/3.6).rgb;
     c=clay*vec3(1.84,2.01,1.93)+vec3(.014,.021,.016);
     vec2 relief=texture(tilesN,st/3.6).rg-.5;
     n=normalize(n+.65*(tangent*relief.x+vertical*relief.y));
     gloss=.084;
   }else if(kind==11||kind==6){
     c=texture(stone,st/3.3).rgb*vec3(1.63,1.71,1.68);
     vec2 detail=texture(stoneN,st/3.3).rg-.5;
     n=normalize(n+(tangent*detail.x+vertical*detail.y)*1.36);
   }else if(kind==24){
     vec2 uv=clamp(albedo.rg,vec2(.003),vec2(.997));
     c=texture(walnut,uv).rgb*1.08;
     gloss=.037;
   }else if(kind==8||kind==9){
     vec3 timber=texture(wood,st.yx/2.8).rgb;
     c=mix(vec3(.22,.121,.073),timber*.72,.36);
     gloss=.026;
   }else if(kind==10){
     c=vec3(.55,.43,.3);
     vec3 reflected=reflect(-normalize(v),n);
     c*=.7+.66*smoothstep(-.35,.35,reflected.z);
     gloss=.54;
   }
   else if(kind==17){
     c=mix(texture(grass,st/6.).rgb,texture(grass,st/32.).rgb,.48)*vec3(.87,1.07,.81);
   }else if(kind==22){
     vec3 leaf=texture(foliage,st/2.7).rgb;
     c*=.70+.5*leaf.g+.18*texture(grass,st/3.).g;
     c*=vec3(.85,.76,.58);
   }else if(kind==3||kind==4){
     gloss=.12;c*=vec3(1.,1.01,1.05);
     if(a.z>.8 && max(a.x,a.y)>.03){
       // Integrate each standing seam over the projected pixel footprint.
       float u=(a.x>a.y?p.y:p.x)/.345;
       float px=max(.001,fwidth(u));
       float edge=abs(fract(u)-.5);
       float rib=clamp((.032+.5*px-edge)/px,0.,min(1.,.064/px));
       c*=1.-.35*mix(rib,.064,smoothstep(.35,.85,px));
     }
   }
   float sun=lightAt(normalize(normal),l);
   float diffuse=max(dot(n,l),0.);
   if(kind==22)diffuse=.18+.82*diffuse;
   vec3 ambient=mix(vec3(.38,.25,.17),vec3(.51,.64,.84),.5+.5*n.z);
   // Warm bounce from the clay in the lower part of the court.
   ambient+=vec3(.125,.053,.019)*(1.-a.z)*exp(-max(0.,p.z)*.36);
   ambient*=mix(.18,1.,ao*ao);
   if(p.x>15.&&p.x<21.&&p.y<0.&&p.y> -10.)ambient*=.65;
   c=pow(max(c,vec3(0)),vec3(2.2))*(ambient+vec3(1.43,1.22,1.06)*sun*diffuse*(.74+.26*ao));
   float grazing=pow(1.-clamp(dot(n,normalize(v)),0.,1.),4.);
   c+=gloss*sun*pow(max(0.,dot(n,normalize(l+normalize(v)))),28.);
   if(pass==0 && kind==5 && abs(p.z)<.01 && a.z>.95 && eye.z>.05 && eye.z<12.){
     vec2 uv=gl_FragCoord.xy/viewportSize;
     vec3 reflection=textureLod(courtyard,uv+n.xy*.12,3.1+1.6*grazing).rgb;
     float sheen=(.04+.19*grazing)*(1.-smoothstep(6.,12.,eye.z));
     c+=ao*sheen*pow(reflection,vec3(2.2));
   }else c+=gloss*ao*grazing*vec3(.46,.55,.68);
   c=pow(c/(1.+c*.32),vec3(.4545));
   float fog=1.-exp(-pow(length(v)*.00225,2.5));
   outputColor=vec4(mix(c,vec3(.83,.857,.87),fog),1.);
 }`;
  function program(v, f) {
    const pr = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, v],
      [gl.FRAGMENT_SHADER, f],
    ]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, text);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(sh));
      gl.attachShader(pr, sh);
    }
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(pr));
    return pr;
  }
  const model = program(vertex, frag);
  const sky = program(
    `#version 300 es
 out vec2 screen;
 void main(){screen=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.); gl_Position=vec4(screen,.999999,1.);}`,
    `#version 300 es
 precision highp float;
 in vec2 screen;uniform vec2 aperture;uniform vec3 forward,right,up;
 uniform sampler2D panorama;out vec4 color;
 void main(){
  vec3 r=normalize(forward+right*screen.x*aperture.x+up*screen.y*aperture.y);
  vec2 uv=vec2(.5-atan(r.y,r.x)/6.283185-.258,.5-asin(r.z)/3.141593);
  // Longitude wraps across the sky. Keep mip selection continuous at the seam.
  vec2 dx=dFdx(uv),dy=dFdy(uv);
  dx.x-=round(dx.x);dy.x-=round(dy.x);
  color=vec4(mix(vec3(.82,.858,.87),textureGrad(panorama,uv,dx,dy).rgb,smoothstep(-.02,.14,r.z)),1.);
 }`,
  );
  const loc = (p, n) => gl.getUniformLocation(p, n);
  const set = (p, n, x) => gl.uniform1i(loc(p, n), x);
  const texNames = {
    tiles: "terracotta_floor_tiles",
    plaster: "plastered_wall",
    stone: "stacked_stone_wall",
    wood: "wood_table",
    grass: "grass_ground",
    foliage: "leaves",
    stoneN: "stacked_stone_wall_n",
    tilesN: "terracotta_floor_tiles_n",
    panorama: "sky",
    leafmask: "leafmask",
    plasterN: "plastered_wall_n",
    sand: "sand_plaster",
    walnut: "walnut_door",
  };
  let panorama;
  await Promise.all(
    Object.entries(texNames).map(async ([key, name], unit) => {
      const im = new Image();
      im.src = window.bundledTextures?.[name] || "textures/" + name + ".jpg";
      await im.decode();
      const pr = key === "panorama" ? sky : model;
      gl.useProgram(pr);
      set(pr, key, unit);
      gl.activeTexture(gl.TEXTURE0 + unit);
      const texture = gl.createTexture();
      if (key === "panorama") panorama = texture;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
      gl.generateMipmap(gl.TEXTURE_2D);
      const ext = gl.getExtension("EXT_texture_filter_anisotropic");
      if (ext)
        gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    }),
  );
  function upload(arr) {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    return b;
  }
  gl.useProgram(model);
  gl.activeTexture(gl.TEXTURE0 + 13);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  const atlas = new Uint8Array(data, world.byteOffset);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R8,
    world.atlasWidth,
    atlas.length / world.atlasWidth,
    0,
    gl.RED,
    gl.UNSIGNED_BYTE,
    atlas,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  set(model, "ambientMap", 13);
  let vertices = new Uint8Array(data, 0, world.byteOffset);
  const batches = world.batches.map((batch) => batch.slice());
  if (showScreen) {
    const option = new Uint8Array(await unpack(world.screen));
    const combined = new Uint8Array(option.length + vertices.length);
    combined.set(option);
    combined.set(vertices, option.length);
    vertices = combined;
    // Prepend to the campus batch so the option casts shadows and appears in reflections.
    batches.forEach(
      (batch, i) => (batch[i === 0 ? 1 : 0] += option.length / world.stride),
    );
  }
  const mesh = upload(vertices);
  const draws = batches.map(([start, count, instances]) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh);
    function attr(i, num, type, offset, unit = false) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(
        i,
        num,
        type,
        i === 2,
        unit ? 20 : world.stride,
        offset,
      );
      if (unit) gl.vertexAttribDivisor(i, 1);
    }
    attr(0, 3, gl.FLOAT, 0);
    attr(1, 4, gl.UNSIGNED_BYTE, 12);
    attr(2, 3, gl.BYTE, 16);
    attr(3, 1, gl.UNSIGNED_BYTE, 19);
    attr(6, 2, gl.UNSIGNED_SHORT, 20);
    if (instances.length) {
      upload(new Float32Array(instances.flat()));
      attr(4, 4, gl.FLOAT, 0, true);
      attr(5, 1, gl.FLOAT, 16, true);
    }
    return () => {
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, start, count, instances.length || 1);
    };
  });
  gl.vertexAttrib4f(4, 0, 0, 0, 0);
  gl.useProgram(model);
  gl.enable(gl.DEPTH_TEST);
  function shadowMap(D, unit, pass) {
    const fb = gl.createFramebuffer(),
      shadow = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      D,
      D,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    );
    for (const [k, v] of [
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      shadow,
      0,
    );
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error("Shadow buffer unavailable");

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return () => {
      gl.useProgram(model);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, D, D);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      set(model, "pass", pass);
      draws.slice(0, world.firstLeaves).forEach((draw) => draw());
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, shadow);
    };
  }
  set(model, "shade", 14);
  set(model, "nearShade", 15);
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const globalShadow = shadowMap(Math.min(4096, maxSize), 14, 1);
  const localShadow = shadowMap(2048, 15, 3);
  globalShadow();
  // Snap the near shadow camera to whole texel blocks in the sun's coordinate
  // system. A turn in place never moves the shadows or regenerates this map.
  let tileX, tileY;
  function updateShadow([x, y, z]) {
    const h = Math.hypot(0.74, 0.52);
    const u = (-0.52 * (x - 25) - 0.74 * (y - 4)) / h;
    const v =
      ((-0.74 * (x - 25) + 0.52 * (y - 4)) / h + h * (z - 3)) /
      Math.hypot(1, h);
    const a = Math.round(u / 1.5) * 1.5,
      b = Math.round(v / 1.5) * 1.5;
    if (tileX === a && tileY === b) return;
    tileX = a;
    tileY = b;
    gl.useProgram(model);
    gl.uniform2f(loc(model, "localCentre"), a, b);
    localShadow();
  }
  // Sample the object and its camera-space depth without repainting the visible canvas.
  const sample = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, sample);
  for (const [attachment, format] of [
    [gl.COLOR_ATTACHMENT0, gl.RGBA8],
    [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24],
  ]) {
    const buffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, format, 1, 1);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      attachment,
      gl.RENDERBUFFER,
      buffer,
    );
  }
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error("Picking buffer unavailable");
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  // A low-resolution mirrored view gives the clay a broad, moving reflection.
  // Only the sky program uses the panorama unit during the regular pass.
  const reflection = gl.createFramebuffer(),
    clayMap = gl.createTexture();
  const skyUnit = Object.keys(texNames).indexOf("panorama");
  gl.activeTexture(gl.TEXTURE0 + skyUnit);
  gl.bindTexture(gl.TEXTURE_2D, clayMap);
  gl.texStorage2D(gl.TEXTURE_2D, 9, gl.RGBA8, 384, 256);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    gl.LINEAR_MIPMAP_LINEAR,
  );
  for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, reflection);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    clayMap,
    0,
  );
  const tileDepth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, tileDepth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 384, 256);
  gl.framebufferRenderbuffer(
    gl.FRAMEBUFFER,
    gl.DEPTH_ATTACHMENT,
    gl.RENDERBUFFER,
    tileDepth,
  );
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error("Reflection buffer unavailable");
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, panorama);
  gl.useProgram(model);
  set(model, "courtyard", skyUnit);
  function reflectCourt(
    { pos, forward, right, up, angle },
    aspect,
    wall = null,
  ) {
    gl.useProgram(model);
    gl.bindFramebuffer(gl.FRAMEBUFFER, reflection);
    gl.viewport(0, 0, 384, 256);
    gl.activeTexture(gl.TEXTURE0 + skyUnit);
    gl.bindTexture(gl.TEXTURE_2D, panorama);
    gl.clearColor(0.78, 0.83, 0.89, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.clearColor(0, 0, 0, 0);
    for (const [key, [x, y, z]] of Object.entries({
      eye: pos,
      forward,
      right,
      up,
    }))
      if (wall === null) gl.uniform3f(loc(model, key), x, y, -z);
      else
        gl.uniform3f(loc(model, key), x, (key === "eye" ? 2 * wall : 0) - y, z);
    if (wall !== null) gl.uniform1f(loc(model, "mirrorY"), wall);
    gl.uniform2f(loc(model, "aperture"), angle * aspect, angle);
    set(model, "pass", wall === null ? 4 : 5);
    draws[0]();
    draws[1]();
    if (wall !== null) {
      gl.useProgram(sky);
      for (const [k, [x, y, z]] of Object.entries({ forward, right, up }))
        gl.uniform3f(loc(sky, k), x, -y, z);
      gl.uniform2f(loc(sky, "aperture"), angle * aspect, angle);
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0 + skyUnit);
    gl.bindTexture(gl.TEXTURE_2D, clayMap);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  let last,
    artTexture = null;
  const panel = gl.createVertexArray();
  gl.bindVertexArray(panel);
  const panelBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, panelBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(6);
  gl.vertexAttribPointer(6, 2, gl.FLOAT, false, 20, 12);
  let panelCount = 0;
  function setArtwork(bitmap, faces) {
    if (artTexture) gl.deleteTexture(artTexture);
    artTexture = null;
    if (!bitmap) return;
    // Transparent user artwork fills the same wall at the native door position.
    if (!faces) {
      faces = [];
      for (const [a, b, z] of [
        [-33, -22.548, 0.64],
        [-22.548, -21.452, 2.94],
        [-21.452, -11, 0.64],
      ])
        for (const [y, h] of [
          [a, z],
          [b, z],
          [b, 8.46],
          [a, 8.46],
        ])
          faces.push([55.132, y, h, (y + 33) / 22, (8.46 - h) / 7.82]);
    }
    const vertices = [];
    for (let i = 0; i < faces.length; i += 4) {
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const [x, y, z, u, v] = faces[i + k];
        vertices.push(x, y, z, u - 0.5, v - 0.5);
      }
    }
    panelCount = vertices.length / 5;
    gl.bindBuffer(gl.ARRAY_BUFFER, panelBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    gl.activeTexture(gl.TEXTURE0 + skyUnit);
    artTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, artTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, panorama);
  }
  function draw(cam, pick) {
    if (!pick) last = cam;
    const { pos, forward, up, right, angle } = cam;
    const scale = Math.min(devicePixelRatio, 1.65, 2100 / innerWidth);
    const w = Math.round(innerWidth * scale),
      h = Math.round(innerHeight * scale);
    if (w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
    }
    const reflect = !pick && pos[2] > 0.05 && pos[2] < 12;
    if (pick) gl.bindFramebuffer(gl.FRAMEBUFFER, sample);
    else {
      updateShadow(pos);
      if (reflect) reflectCourt(cam, w / h);
    }
    const x = pick ? Math.floor(pick[0] * scale) : 0,
      y = pick ? h - 1 - Math.floor(pick[1] * scale) : 0;
    gl.viewport(-x, -y, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const pr of pick ? [model] : [model, sky]) {
      gl.useProgram(pr);
      for (const [k, v] of Object.entries({ forward, up, right, eye: pos }))
        gl.uniform3fv(loc(pr, k), v);
      gl.uniform2f(loc(pr, "aperture"), (angle * w) / h, angle);
      if (pr === model) {
        gl.uniform2f(loc(pr, "viewportSize"), w, h);
        set(pr, "pass", pick ? 2 : 0);
        draws.forEach((d, i) => {
          if (i !== world.glassBatch && (!pick || i < 2)) d();
        });
      } else {
        if (reflect) gl.bindTexture(gl.TEXTURE_2D, panorama);
        gl.bindVertexArray(null);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    if (!pick && (world.glassBatch !== undefined || artTexture)) {
      // Reuse the reflection attachment and texture unit after the clay pass.
      const hasGlass = world.glassBatch !== undefined && pos[2] < 40;
      if (hasGlass) {
        const wall = forward[1] < 0 ? -0.155 : 40.05;
        reflectCourt(cam, w / h, wall);
        gl.viewport(0, 0, w, h);
      }
      gl.useProgram(model);
      for (const [key, value] of Object.entries({
        forward,
        right,
        up,
        eye: pos,
      }))
        gl.uniform3fv(loc(model, key), value);
      gl.activeTexture(gl.TEXTURE0 + skyUnit);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(
        gl.SRC_ALPHA,
        gl.ONE_MINUS_SRC_ALPHA,
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA,
      );
      gl.depthMask(false);
      if (artTexture) {
        gl.bindTexture(gl.TEXTURE_2D, artTexture);
        set(model, "pass", 7);
        gl.bindVertexArray(panel);
        gl.drawArrays(gl.TRIANGLES, 0, panelCount);
      }
      if (hasGlass) {
        gl.bindTexture(gl.TEXTURE_2D, clayMap);
        set(model, "pass", 6);
        draws[world.glassBatch]();
      }
      gl.bindTexture(gl.TEXTURE_2D, panorama);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    if (pick) {
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      return { id: pixel[0], distance: pixel[1] + pixel[2] / 256 };
    }
  }
  return {
    draw,
    setArtwork,
    pick: (x, y) => draw(last, [x, y]).id,
    focusDistance: (cam) =>
      draw(cam, [innerWidth / 2, innerHeight / 2]).distance,
  };
}
