// Carp are drawn as translucent, scale-backed forms rather than flat decals.
// Local x runs from the tail fork to the nose. The spine bends progressively
// towards the tail while the head leads, so the fish keep a believable weight
// as they turn through the pond.
vec3 koi(vec3 color,vec2 p,float phase,float scale,vec3 spots){
  vec2 q=p/scale;
  if(abs(q.x)>1.6||abs(q.y)>.8)return color;
  float tail=sat((1.-q.x)*.52);
  q.y+=sin(phase*.82+q.x*3.)*tail*tail*.28;
  float x=q.x;
  float y=abs(q.y);
  float bodyWidth=sqrt(max(.0,1.-sq((x-.15)/.85)))*(.196+.112*x);
  float d=max(y-bodyWidth,max(-x-.70,x-1.));
  float blend=.0017/scale;
  float body=1.-smoothstep(-blend,blend,d);
  float end=smoothstep(.52,1.25,-x);
  float split=abs(y-end*.098)-(.015+end*.105);
  float fin=1.-smoothstep(.0,blend,max(split,max(x+.48,-x-1.06-y*.5)));
  vec2 g=turn(.55)*vec2(x-.21,y-.2);
  fin=max(fin,1.-smoothstep(.17,.22,length(g*vec2(.78,1.7))));
  float shadow=exp(-14.*max(0.,d));
  color*=1.-shadow*.2;
  color=mix(color,vec3(.97,.83,.63),fin*.7);
  vec3 ivory=vec3(1.,.96,.84);
  float pattern=noise(q*6.+8.2)*.69+noise(q*14.7)*.31;
  vec3 patternColor=mix(ivory,spots,smoothstep(.4,.46,pattern));
  patternColor=mix(patternColor,spots,(1.-smoothstep(.1,.4,length(q-vec2(.7,0.)))));
  // A soft directional light rolls over the belly, then breaks into small
  // scale rows. The pattern is irregular enough to avoid a tiled texture.
  vec2 normal=normalize(vec2((x-.08)*.86,y*1.72)+vec2(.001,.002));
  float light=sat(.62+.38*dot(normal,vec2(-.52,-.71)));
  float scaleRows=.5+.5*sin(q.x*42.+q.y*8.+noise(q*3.8)*3.1);
  float scaleGlint=smoothstep(.72,.96,scaleRows)*smoothstep(.2,.8,pattern);
  patternColor*=mix(.78,1.08,light);
  patternColor+=vec3(1.,.92,.66)*scaleGlint*.075;
  patternColor*=1.-y*.96;
  // Eye, gill plate and the thin lateral line sell the head turn at small
  // sizes without making the fish look illustrated.
  float eye=disc(q-vec2(.78,-.125),.041);
  float pupil=disc(q-vec2(.79,-.127),.022);
  float eyeGlint=disc(q-vec2(.781,-.141),.008);
  float gill=1.-smoothstep(.006,.018,abs(length((q-vec2(.57,.01))*vec2(1.,.72))-.105));
  float lateral=1.-smoothstep(.009,.018,abs(y+.012*sin(x*8.)));
  patternColor=mix(patternColor,vec3(.19,.22,.2),gill*.36*body);
  patternColor=mix(patternColor,vec3(.26,.33,.27),lateral*.24*body);
  patternColor=mix(patternColor,vec3(.035,.045,.04),pupil);
  patternColor+=vec3(1.)*eyeGlint;
  patternColor=mix(patternColor,vec3(.12,.2,.18),eye*.55);
  // A translucent dorsal fin catches the light a moment after the body.
  float dorsal=1.-smoothstep(.0,.025,max(abs(q.x-.05)-.4,q.y-.12));
  patternColor=mix(patternColor,vec3(.86,.72,.54),dorsal*.2);
  return mix(color,patternColor,body*.94);
}
float wake(vec2 p,float phase){
  float r=fract(t*.22+phase);
  float d=length(p)-r*.23;
  return exp(-85.*abs(d))*sin(d*337.)*sin(PI*r);
}
// A small pond turtle moves below the surface. Its shell uses a soft dome,
// irregular scutes and a reflected rim, so it stays believable at both full
// wallpaper size and the compact theme preview.
vec3 turtle(vec3 color,vec2 p,float phase,float scale){
  vec2 q=p/scale;
  if(abs(q.x)>1.28||abs(q.y)>1.02)return color;
  q.y+=sin(phase*.42)*.025;
  float shellDist=length((q-vec2(-.03,0.)) * vec2(.78,1.12));
  float shell=1.-smoothstep(.72,.98,shellDist);
  float rim=1.-smoothstep(.79,.99,shellDist);
  float head=1.-smoothstep(.05,.15,length((q-vec2(.72,-.01))*vec2(1.,.88)));
  float neck=1.-smoothstep(.03,.12,max(abs(q.y)-.1,q.x-.37));
  float legA=1.-smoothstep(.03,.13,length((q-vec2(-.38,.33))*vec2(1.,.68)));
  float legB=1.-smoothstep(.03,.13,length((q-vec2(.25,.34))*vec2(1.,.68)));
  float legC=1.-smoothstep(.03,.12,length((q-vec2(-.4,-.3))*vec2(1.,.68)));
  float legD=1.-smoothstep(.03,.12,length((q-vec2(.23,-.31))*vec2(1.,.68)));
  float limbs=max(max(legA,legB),max(legC,legD));
  vec2 n=normalize(vec2((q.x+.03)*.78,q.y*1.12)+vec2(.001,.002));
  float light=sat(.61+.39*dot(n,vec2(-.48,-.72)));
  float scute=.5+.5*sin(q.x*10.+q.y*8.+noise(q*3.2)*2.2);
  vec3 shellCol=mix(vec3(.2,.34,.22),vec3(.34,.48,.28),scute);
  shellCol*=mix(.7,1.08,light);
  shellCol+=vec3(.76,.84,.58)*smoothstep(.72,.95,scute)*.08;
  vec3 turtleCol=color;
  turtleCol=mix(turtleCol,vec3(.32,.46,.28),limbs*.68);
  turtleCol=mix(turtleCol,vec3(.48,.58,.34),neck*.72);
  turtleCol=mix(turtleCol,shellCol,shell*.93);
  turtleCol+=vec3(.88,.95,.68)*rim*.1;
  float eye=disc(q-vec2(.8,-.055),.018);
  turtleCol=mix(turtleCol,vec3(.04,.06,.035),eye*.85);
  turtleCol+=vec3(1.,.94,.72)*disc(q-vec2(.805,-.061),.005)*.55;
  float mask=max(shell,max(max(head,neck),limbs));
  return mix(color,turtleCol,mask*.58);
}
vec3 shade(){
  vec2 s=planar(uv);
  float u=t*.16;
  vec2 p=landscape();
  vec3 col=photo(p);
  float ripple=wake(s-vec2(.32*ratio,.16),0.)+wake(s+vec2(.31*ratio,.07),.48);
  float shade=noise(p*vec2(18.,28.)-vec2(t*.12,t*.22));
  float water=smoothstep(.55,.79,col.g)*smoothstep(.39,.68,col.b);
  vec2 region=vec2(.39*ratio,.38);
  vec2 loc=vec2(cos(u+.92),sin(u+.92))*region;
  vec2 dir=vec2(-sin(u+.92),cos(u+.92))*region;
  vec2 pos=turn(-atan(dir.y,dir.x))*(s-loc);
  float size=min(1.,ratio*.9+.38);
  vec3 fish=koi(col,pos,t*4.5,.09*size,vec3(1.,.31,.16));
  float angle=2.64-u*.78;
  loc=vec2(cos(angle),sin(angle))*region*.91;
  dir=vec2(sin(angle),-cos(angle))*region;
  pos=turn(-atan(dir.y,dir.x))*(s-loc);
  fish=koi(fish,pos,t*4.7+2.9,.073*size,vec3(.97,.54,.14));
  // A smaller, deeper carp gives the pond scale and prevents the composition
  // from feeling like two repeated decals.
  float angle3=-1.18+u*.47;
  vec2 region3=vec2(.31*ratio,.27);
  loc=vec2(cos(angle3),sin(angle3))*region3+vec2(.08*ratio,.04);
  dir=vec2(-sin(angle3),cos(angle3))*region3;
  pos=turn(-atan(dir.y,dir.x))*(s-loc);
  fish=koi(fish,pos,t*3.9+1.35,.052*size,vec3(.68,.22,.12));
  col=mix(col,fish,water);
  col+=vec3(.16,.12,.1)*ripple*water;
  col+=vec3(.075,.064,.055)*water*(shade-.41);
  float caustic=noise(p*vec2(31.,48.)+vec2(t*.12,-t*.17));
  col+=vec3(.34,.56,.45)*smoothstep(.74,.94,caustic)*water*.06;
  vec2 turtlePos=vec2(-.05*ratio+.18*sin(t*.09),.22+.06*sin(t*.14));
  vec2 turtleDir=vec2(cos(t*.09),sin(t*.09)*.32);
  vec2 turtleLocal=turn(-atan(turtleDir.y,turtleDir.x))*(s-turtlePos);
  col=turtle(col,turtleLocal,t*.8,.045);
  return col;
}
