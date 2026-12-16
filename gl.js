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
 uniform highp int pass,variant;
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
   if(id==15 && variant>0 && kind<30){
     gl_Position=vec4(2.,2.,2.,1.); return;
   }
   if(kind>=30){
     // Relief vertices are in half-millimetres, relative to the front wall.
     p=vec3(45.5,-22.,0.)+pos*.0005; id=15;
   }
   if(pass==7){
     gl_Position=vec4((p.x-45.5)/10.,(p.z-5.)/5.,(p.y+33.)*1.8,1.);return;
   }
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
 uniform highp int pass,variant;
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
 uniform float night;
 uniform int lightCount,hasIrradiance;
 uniform vec4 lamps[24];

 // Elevation depth of the actual selected geometry. Sample the millwork
 // around each point to soften contact shadows independent of view direction.
 float depthAt(vec2 xz){
   vec2 uv=(vec2(xz.x-35.5,xz.y)*102.4+vec2(0.,float(textureSize(ambientMap,0).y-1024)));
   return textureLod(ambientMap,uv/vec2(textureSize(ambientMap,0)),0.).r*.8-.4;
 }
 float reliefAO(){
   if(p.y> -32.65 || p.z<.795 || p.z>9.56) return .94;
   float occluded=0.;
   for(int i=0;i<16;i++){
     float f=float(i)+.5;
     vec2 q=vec2(cos(2.4*f),sin(2.4*f))*(.017+.00112*f*f);
     float height=depthAt(p.xz+q)+p.y+33.;
     occluded+=smoothstep(.008,.03+.55*length(q),height);
   }
   return 1.-.051*occluded;
 }
 // Rendered using a neutral Cycles receiver on each actual wall and tread.
 // These charts contain only incident illumination, with no diffuse colour.
 // The facade draw reuses the leaf-alpha texture slot on 16-unit GPUs.
 vec3 incoming(vec2 uv) {
    vec2 pt=uv*vec2(.05,.0375);
    vec3 d=textureLod(leafmask,pt,0.).rgb;
    vec3 e=textureLod(leafmask,pt+vec2(0.,.5),0.).rgb;
    d*=d;e*=e;
    return .69*mix(d/max(vec3(.03),1.-d),e/max(vec3(.03),1.-e),night);
 }
 // A soft highlight shoulder keeps reflections luminous without clipping
 // any one colour channel. Desaturate only the brightest light sources.
 vec3 photograph(vec3 x){
    x=max(vec3(.0),x);
    float peak=max(max(x.r,x.g),x.b);
    float k=.57;
    float mapped=peak<k?peak:k+(1.-k)*(1.-exp(-(peak-k)/(1.-k)));
    vec3 compressed=x*(mapped/max(.0001,peak));
    return pow(mix(compressed,vec3(mapped),.74*smoothstep(1.12,5.2,peak)),vec3(.4545));
 }
 // Positions in metres follow the actual number of piers, arms and bays.
 vec3 illumination(vec3 n,vec3 v,float gloss){
    vec3 color=vec3(0.);
    float warm=0.;
    if(p.x>33. && p.x<58. && p.y< -31.9 && variant>0) {
      for(int k=0;k<24;k++){
        if(k>=lightCount)break;
        vec4 f=lamps[k];
        vec3 d=vec3(f.x+45.5,-33.72,f.y)-p;
        if(abs(d.x)>5.4)continue;
        if(f.z==0.){
           d.y+=.515;
           float spacing=.132*f.w;
           d.x-=spacing*clamp(round(d.x/spacing),-3.,3.);
           warm+=.28/(1.+dot(d,d)*6.)+4.2*exp(-dot(d,d)*46.);
        }else{
           float travel=-f.z*d.z;
           float dist2=dot(d,d);
           float cone=smoothstep(.24,.92,(travel-.53*d.y)/sqrt(dist2*1.281));
           float flux=f.w*(.078+cone*2.35)/(.46+dist2);
           if(f.y>5.6 && f.z<0.)flux*=.49;
           warm+=flux*(.32+max(dot(n,normalize(d)),0.));
           vec3 halfVector=normalize(normalize(d)+v);
           float nh=clamp(dot(n,halfVector),0.,1.);
           float roughness=kind==39?.135:kind==31?.21:.305;
           float a2=roughness*roughness;
           float denom=nh*nh*(a2-1.)+1.;
           color+=vec3(1.,.71,.41)*gloss*flux*.37*a2/(denom*denom);
           // Luminous sweep along the polished clay in front of the steps.
           if(p.z<.81)warm+=.52*f.w*exp(-1.5*d.x*d.x-.037*d.y*d.y);
        }
      }
      warm+=.20*exp(-.12*(p.y+33.)*(p.y+33.));
      float edge=smoothstep(33.,35.7,p.x)*(1.-smoothstep(55.3,58.,p.x));
      warm=mix(.086,warm,edge);
    } else if(kind>=30 && id==15){
      float u=mod(p.y+32.25,3.72)-1.86;
      warm=.16+1.67*exp(-1.1*u*u-.38*abs(p.z-4.08));
    } else if(id!=0 && (kind<=16 || kind==24) && kind!=5 && kind!=7){
      // Indirect light and warm, low-level wall washers around the campus.
      float along=abs(n.x)>abs(n.y)?p.y:p.x;
      float dx=mod(along+2.,4.)-2.;
      float z=max(.0,p.z-.35);
      warm+=(.22+2.25*exp(-4.*dx*dx/(.38+z)))*exp(-.53*z);
      if(kind==24||kind==8||kind==9)warm+=.69;
      if(id>=16 && id<=19) warm+=.64*exp(-.45*abs(mod(p.z+3.,6.)-3.));
    } else if(kind==5 || kind==7){
      warm+=.086;
    }
    return vec3(1.,.492,.152)*warm+color;
 }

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
   if(pass==7){outputColor=vec4((-p.y-33.)/.8+.5,0.,0.,1.);return;}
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
     outputColor=vec4(mix(tint*mix(1.,.22,night),reflection,.82),light+.4*fresnel);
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
     outputColor=vec4(mix(vec3(1.),vec3(.094,.16,.27),night)*mix(green*(.38+.43*normal.z+.43*lightAt(vec3(0,0,1),vec3(0,0,1))),vec3(.82,.858,.87),1.-exp(-pow(length(eye-p)*.00225,2.5))),1.);
     return;
   }
   vec3 n=normalize(normal),v=eye-p,l=normalize(vec3(.74,-.52,1.));
   if(dot(n,v)<0.)n=-n;
   vec3 a=abs(n); vec2 st=a.z>.64?p.xy:(a.x>a.y?p.yz:p.xz);
   vec3 c=albedo;
   vec3 chart=texture(ambientMap,lightUV/vec2(textureSize(ambientMap,0))).rgb;
   float ao=chart.r;
   vec3 tangent=a.z>.64||a.x<a.y ? vec3(1,0,0) : vec3(0,1,0);
   vec3 vertical=a.z>.64 ? vec3(0,1,0) : vec3(0,0,1);
   float gloss=.0;
   if(kind==1||kind==2||kind==12||kind==16||kind==45){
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
   }else if(kind==5||kind==7||kind==46){
     vec3 clay=texture(tiles,st/3.6).rgb;
     if(kind==46 && a.z<.5)clay*=.83;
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
   }else if(kind==8||kind==9||kind==47||kind==48||kind==52){
     vec3 timber=texture(wood,st.yx/2.8).rgb;
     c=mix(vec3(.22,.121,.073),timber*.72,.36);
     if(kind>=47)c*=kind==47?vec3(.81,.74,.75):vec3(.57,.49,.51);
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
   }else if(kind==3||kind==4||kind==49){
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
   vec3 glint=vec3(0.);
   if(kind>=30){
     ao=reliefAO();
     if(kind==45){
        vec3 aggregate=texture(sand,st/2.8).rgb-vec3(.876,.727,.543);
        float floatMarks=texture(plaster,st/4.78).g-.69;
        float weather=texture(plaster,st/8.46+vec2(.47,.34)).g-.69;
        c=vec3(.807,.701,.571)*(1.+aggregate*1.13+floatMarks*.93+weather*.58);
        vec2 rough=texture(plasterN,st/1.04).rg-.5;
        n=normalize(n+.20*(tangent*rough.x+vertical*rough.y));
        c*=.89+.11*smoothstep(.78,1.16,p.z);
     }else if(kind==34 || kind==35) {
        c*=1.+(texture(sand,st/2.8).rgb-vec3(.876,.727,.543));
        gloss=.018;
     }else if(kind==33 || kind==50)gloss=.13;
     else if(kind==41){
       c=texture(wood,st*.41).rgb*vec3(1.15,.73,.41);gloss=.22;
     }else if(kind<45 || kind==51) {
        vec2 fine=texture(plasterN,st*.93).rg-.5;
        n=normalize(n+(tangent*fine.x+vertical*fine.y)*(kind==51?3.:.19));
        if(kind==36||kind==42){
          float vein=texture(stone,st*vec2(.16,.37)+vec2(0.,st.x*.08)).g;
          c=mix(c,vec3(.99,.77,.47),smoothstep(.25,.36,vein));
        }
        vec3 r=reflect(-normalize(v),n);
        float horizon=smoothstep(-.25,.22,r.z);
        float shine=.48+.62*horizon+.27*pow(max(0.,r.y*-.8+r.z*.6),6.);
        // A filtered panorama provides moving highlights on burnished gold.
        vec2 env=vec2(.5-atan(r.y,r.x)/6.283185-.258,.5-asin(clamp(r.z,-1.,1.))/3.141593);
        vec3 reflected=textureLod(foliage,env,kind==31?3.25:4.45).rgb;
        float band=smoothstep(-.13,.28,r.z);
        float fresnel=pow(1.-max(0.,dot(n,normalize(v))),4.);
        vec3 surroundings=mix(vec3(.32,.173,.101),reflected*reflected,band);
        glint=(.11+.5*fresnel)*surroundings*mix(c,vec3(1.),.32)*mix(1.,.26,night);
        c*=shine*(.77+.31*reflected.g);
        if(kind>=38 && kind<=40){
          float swirls=texture(plaster,st/.79).r;
          c*=.49+.94*swirls;
          glint*=.7;
        }
        if(kind==30 || kind==31 || kind==44){
           float patina=texture(stone,st/1.13).r;
           c*=.83+patina*.59;
        }
        gloss=kind==32 || kind==43?.18:.68;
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
   vec3 daylight=ambient+vec3(1.43,1.22,1.06)*sun*diffuse*(.74+.26*ao);
   vec3 lit=vec3(0.);
   if(night>0.){
     lit=(vec3(.044,.076,.161)*(.63+.37*n.z)+illumination(n,normalize(v),gloss))*mix(.15,1.,ao*ao);
     if(kind==33)lit+=vec3(.23,.182,.128);
     if(kind==50)lit+=vec3(7.,3.7,1.3);
   }
   if(kind<25 && lightUV.x+lightUV.y>1.1 && chart.g+chart.b>.008){
      // Diffuse radiance from the architectural charts. Keep the sharp sun map
      // at full resolution and use the measured colour spill for contact light.
      vec2 m=chart.gb*chart.gb;
      vec2 bounce=vec2(1.,.22)*m/max(vec2(.03),1.-m);
      vec3 fill=mix(vec3(1.09,.89,.69),vec3(.84,.96,1.18),.5+.5*n.z);
      daylight=mix(daylight,fill*min(2.4,bounce.x)*(1.+.22*dot(n-normal,l)),.43);
      lit=mix(lit,vec3(1.38,.82,.41)*min(2.8,bounce.y)+vec3(.018,.037,.089)*ao,.57);
   }
   vec3 energy=mix(daylight,lit,night);
   if(hasIrradiance==1 && p.x>36. && p.x<55.){
     float u=p.x-35.5;
     if(kind==45 && abs(p.y+33.)<.002 && normal.y<-.998 && p.z>=.8 && p.z<10.){
       vec3 bounced=incoming(vec2(u,p.z));
       float mineral=dot(n-normal,normalize(vec3(.5,0.,1.)));
       energy=bounced*mix(.96,1.14,night)*clamp(1.+mineral*.63,.65,1.34);
       energy*=mix(.8,1.,smoothstep(.80,1.12,p.z));
     }else if(kind==46 && p.y< -33. && p.z<=.801){
       float j=clamp(ceil(p.z/.16-.002)-1.,0.,4.);
       float row=p.y+33.+.31*(5.-j);
       if(normal.z>.999 && row>=0. && row<.311)
          energy=incoming(vec2(u,10.29+j*.36+clamp(row,.016,.294)))*.93;
       if(normal.y<-.999 && abs(row)<.002 && p.z-j*.16<.115)
          energy=incoming(vec2(u,12.23+j*.2+clamp(p.z-j*.16,.022,.093)))*.85;
     }
   }
   if(kind==47 || kind==48 || kind==52)energy*=1.32;
   if(kind==46)energy*=mix(.97,1.31,night);
   c=pow(max(c,vec3(.0)),vec3(2.2))*energy+glint*ao;
   if(kind==53 || kind==54)c+=night*vec3(4.25,3.03,1.67)*(.05+.95*smoothstep(.83,.98,max(abs(n.x),abs(n.y)))*step(.5,max(-n.x,-n.y)));
   if(kind==5 && p.x>36. && p.x<55. && p.y< -34.55 && variant>0)
     c*=.51+.49*smoothstep(0.,.27,-34.55-p.y);
   float grazing=pow(1.-clamp(dot(n,normalize(v)),0.,1.),4.);
   c+=gloss*sun*(1.-.96*night)*pow(max(0.,dot(n,normalize(l+normalize(v)))),28.);
   if(pass==0 && kind==5 && abs(p.z)<.01 && a.z>.95 && eye.z>.05 && eye.z<12.){
     vec2 uv=gl_FragCoord.xy/viewportSize;
     vec3 reflection=textureLod(courtyard,uv+n.xy*.12,3.1+1.6*grazing).rgb;
     float sheen=(.04+.19*grazing+night*.22)*(1.-smoothstep(6.,12.,eye.z));
     c+=ao*sheen*pow(reflection,vec3(2.2));
   }else c+=gloss*ao*grazing*mix(vec3(.46,.55,.68),vec3(.11,.095,.069),night);
   c=mix(pow(c/(1.+c*.32),vec3(.4545)),photograph(c*.89),kind>=30?.86:.23);
   float fog=1.-exp(-pow(length(v)*.00225,2.5));
   outputColor=vec4(mix(c,mix(vec3(.83,.857,.87),vec3(.08,.13,.226),night),fog),1.);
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
 uniform sampler2D panorama;uniform float night;out vec4 color;
 void main(){
  vec3 r=normalize(forward+right*screen.x*aperture.x+up*screen.y*aperture.y);
  vec2 uv=vec2(.5-atan(r.y,r.x)/6.283185-.258,.5-asin(r.z)/3.141593);
  // Longitude wraps across the sky. Keep mip selection continuous at the seam.
  vec2 dx=dFdx(uv),dy=dFdy(uv);
  dx.x-=round(dx.x);dy.x-=round(dy.x);
  vec3 clouds=textureGrad(panorama,uv,dx,dy).rgb;
  vec3 skyDay=mix(vec3(.82,.858,.87),clouds,smoothstep(-.02,.14,r.z));
  vec3 skyNight=mix(vec3(.115,.202,.326),vec3(.014,.049,.135),smoothstep(-.06,.59,r.z));
  skyNight+=vec3(.065,.103,.178)*(clouds.r-.49);
  color=vec4(mix(skyDay,skyNight,night),1.);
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
  let panorama, leafMask, foliageTexture;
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
      if (key === "leafmask") leafMask = texture;
      if (key === "foliage") foliageTexture = texture;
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
  const ambientTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, ambientTexture);
  const atlas = new Uint8Array(data, world.byteOffset);
  const atlasHeight=atlas.length/(world.irradiance?4:1)/world.atlasWidth;
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    world.irradiance?gl.RGBA8:gl.R8,
    world.atlasWidth,
    atlasHeight + 1024,
    0,
    world.irradiance?gl.RGBA:gl.RED,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.texSubImage2D(
    gl.TEXTURE_2D,
    0,
    0,
    0,
    world.atlasWidth,
    atlasHeight,
    world.irradiance?gl.RGBA:gl.RED,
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
  let activeRelief = null;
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
      activeRelief?.();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0 + unit);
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
    gl.clearColor(0.18, 0.22, 0.27, 1);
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
    activeRelief?.();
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
    request = 0;
  // Reuse the atlas sampler on 16-unit mobile GPUs. This pass stores
  // geometric depth only and is regenerated just when the design changes.
  const elevation = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, elevation);
  for (const [target, format] of [
    [gl.COLOR_ATTACHMENT0, gl.RGBA8],
    [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24],
  ]) {
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, format, 2048, 1024);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, target, gl.RENDERBUFFER, rb);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  function reliefDepth() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, elevation);
    gl.viewport(0, 0, 2048, 1024);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    set(model, "pass", 7);
    activeRelief();
    gl.activeTexture(gl.TEXTURE0 + 13);
    gl.bindTexture(gl.TEXTURE_2D, ambientTexture);
    gl.copyTexSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      atlasHeight,
      0,
      0,
      2048,
      1024,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  // Diffusion around luminous highlights, sampled from this camera frame.
  // This pass only runs at night. Leave depth, UI and object picking untouched.
  const lensPass = program(
    `#version 300 es
     out vec2 uv;
     void main(){
       uv=vec2(gl_VertexID==1?2.:0.,gl_VertexID==2?2.:0.);
       gl_Position=vec4(2.*uv-1.,0.,1.);
     }`,
    `#version 300 es
     precision highp float;
     in vec2 uv;
     uniform sampler2D exposure;
     uniform float amount;
     out vec4 pixel;
     void main(){
       vec3 c=textureLod(exposure,uv,0.).rgb;
       vec3 halo=textureLod(exposure,uv,3.15).rgb;
       vec3 wide=textureLod(exposure,uv,4.8).rgb;
       vec3 scatter=.27*max(halo-.52,0.)+.15*max(wide-.42,0.);
       vec2 radius=uv*2.-1.;
       float falloff=dot(radius,radius);
       vec3 light=c*(1.-.045*falloff)+scatter*(1.-.75*c);
       light=mix(light,wide,.018);
       pixel=vec4(mix(c,light,amount),1.);
     }`,
  );
  const frameTexture = gl.createTexture();
  let nightValue = 0,
    frameWidth = 0,
    frameHeight = 0;
  function diffuseHighlights(w, h) {
    gl.activeTexture(gl.TEXTURE0 + skyUnit);
    gl.bindTexture(gl.TEXTURE_2D, frameTexture);
    if (w !== frameWidth || h !== frameHeight) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGB,
        w,
        h,
        0,
        gl.RGB,
        gl.UNSIGNED_BYTE,
        null,
      );
      for (const edge of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, edge, gl.CLAMP_TO_EDGE);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      frameWidth = w;
      frameHeight = h;
    }
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.useProgram(lensPass);
    set(lensPass, "exposure", skyUnit);
    gl.uniform1f(loc(lensPass, "amount"), nightValue);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.bindTexture(gl.TEXTURE_2D, panorama);
  }
  function lighting(value) {
    nightValue = value;
    for (const pr of [sky, model]) {
      gl.useProgram(pr);
      gl.uniform1f(loc(pr, "night"), value);
    }
  }
  const reliefMeshes = new Map();
  const lightTexture = gl.createTexture();
  const maskUnit = gl.TEXTURE0 + Object.keys(texNames).indexOf("leafmask");
  const envUnit = gl.TEXTURE0 + Object.keys(texNames).indexOf("foliage");
  async function illuminationMap(design) {
    if (!design?.light) return null;
    const img = new Image();
    img.src =
      window.bundledTextures?.[design.light] ||
      "textures/" + design.light + ".jpg?v=" + design.revision;
    try {
      await img.decode();
      return img;
    } catch {
      return null;
    }
  }
  async function loadGeometry(design) {
    if (design.geometry) return unpack(design.geometry);
    const file = await fetch(design.mesh);
    if (!file.ok)
      throw Error(
        "Could not load the facade. Check your connection and try again.",
      );
    return new Response(
      file.body.pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer();
  }
  async function selectRelief(index) {
    const ticket = ++request;
    const design = world.designs[index - 1];
    const [light, bytes] = await Promise.all([
      illuminationMap(design),
      index && !reliefMeshes.has(index) ? loadGeometry(design) : null,
    ]);
    if (ticket !== request) return false;
    if (index && !reliefMeshes.has(index)) {
      const header = new DataView(bytes);
      const count = header.getUint32(0, true),
        length = header.getUint32(4, true);
      const offset = 8 + count * 14;
      if (offset + length * 4 !== bytes.byteLength)
        throw Error("Incomplete facade geometry");
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      upload(new Uint8Array(bytes, 8, count * 14));
      for (const [id, size, type, start] of [
        [0, 3, gl.SHORT, 0],
        [1, 3, gl.UNSIGNED_BYTE, 6],
        [2, 3, gl.BYTE, 10],
        [3, 1, gl.UNSIGNED_BYTE, 9],
      ]) {
        gl.enableVertexAttribArray(id);
        gl.vertexAttribPointer(id, size, type, id === 2, 14, start);
      }
      const elements = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements);
      gl.bufferData(
        gl.ELEMENT_ARRAY_BUFFER,
        new Uint8Array(bytes, offset),
        gl.STATIC_DRAW,
      );
      reliefMeshes.set(index, () => {
        gl.bindVertexArray(vao);
        gl.drawElements(gl.TRIANGLES, length, gl.UNSIGNED_INT, 0);
      });
    }
    if (light) {
      gl.activeTexture(maskUnit);
      gl.bindTexture(gl.TEXTURE_2D, lightTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        light,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, leafMask);
    }
    const drawRelief = reliefMeshes.get(index);
    activeRelief = index
      ? () => {
          gl.activeTexture(envUnit);
          gl.bindTexture(gl.TEXTURE_2D, panorama);
          gl.activeTexture(maskUnit);
          if (light) gl.bindTexture(gl.TEXTURE_2D, lightTexture);
          drawRelief();
          if (light) gl.bindTexture(gl.TEXTURE_2D, leafMask);
          gl.activeTexture(envUnit);
          gl.bindTexture(gl.TEXTURE_2D, foliageTexture);
          gl.activeTexture(gl.TEXTURE0 + skyUnit);
        }
      : null;
    gl.useProgram(model);
    set(model, "variant", index);
    set(model, "hasIrradiance", light ? 1 : 0);
    const lamps = world.designs[index - 1]?.lights || [];
    set(model, "lightCount", lamps.length);
    if (index) {
      if (lamps.length > 24) throw Error("Too many facade lights");
      gl.uniform4fv(loc(model, "lamps[0]"), new Float32Array(lamps.flat()));
      reliefDepth();
    }
    tileX = tileY = undefined;
    globalShadow();
    return true;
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
        activeRelief?.();
      } else {
        if (reflect) gl.bindTexture(gl.TEXTURE_2D, panorama);
        gl.bindVertexArray(null);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    if (!pick && world.glassBatch !== undefined) {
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
      if (hasGlass) {
        gl.bindTexture(gl.TEXTURE_2D, clayMap);
        set(model, "pass", 6);
        draws[world.glassBatch]();
      }
      gl.bindTexture(gl.TEXTURE_2D, panorama);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    if (!pick && nightValue > 0) diffuseHighlights(w, h);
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
    lighting,
    selectRelief,
    pick: (x, y) => draw(last, [x, y]).id,
    focusDistance: (cam) =>
      draw(cam, [innerWidth / 2, innerHeight / 2]).distance,
  };
}
