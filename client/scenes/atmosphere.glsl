// Perspective camera in units of frame height, y pointing down. Sample a
// volume at adjacent slices of the seeded table, without a 3D texture upload.
float density3(vec3 p) {
  float z=floor(p.z);
  float f=fract(p.z);
  vec2 shift=vec2(37.,17.);
  return mix(noise(p.xy+z*shift),noise(p.xy+(z+1.)*shift),f*f*(3.-2.*f));
}

float hazeVolume(vec2 q,vec2 light,float phase,float distanceToSurface){
  vec3 ray=normalize(vec3(q,1.45));
  float transmission=1.;
  float scatter=0.;
  // Front-to-back integration. Each sample sees a moving cloud of moisture
  // and a different occluder in the slanted light above it.
  for(int i=0;i<6;i++){
    float z=(float(i)+.5)*(distanceToSurface/6.);
    vec3 v=ray*z;
    float density=density3(v*vec3(3.,5.,2.4)+vec3(-phase*.41,phase*.08,phase*.15));
    vec2 source=v.xy-vec2(light.x,light.y)*(.68+.4*z);
    float beam=noise(vec2(source.x*8.+source.y*3.+phase*.33,v.z*1.4));
    float attenuation=density*(.04+.14*beam)*(distanceToSurface/2.);
    scatter+=transmission*attenuation*(.4+.6*beam);
    transmission*=1.-attenuation;
  }
  return scatter;
}

// One view-aligned layer of world-space particles at a chosen depth. A
// particle stays within its cell, glides with the wind, and fades at focus.
// A monotonic world-space flow avoids a simultaneous respawn at loop seams.
vec2 motes(vec2 q,vec2 velocity,float depth,float radius,float seed,float density){
  float z=depth+.033*sin(t*.53+seed)*step(.001,length(velocity));
  vec2 world=q*(z/1.45);
  vec2 grid=(world-velocity*t)*15.+vec2(3.31,23.17)*seed;
  vec2 cell=floor(grid);
  vec2 local=fract(grid)-.5;
  vec4 random=texture(seeds,(cell+vec2(.5))/256.);
  if(random.x>density)return vec2(0.);
  float phase=TAU*random.z+t*(.46+.59*random.w);
  vec2 offset=(random.yz-.5)*.53+vec2(.071*cos(phase),.037*sin(phase*1.12));
  vec2 d=local-offset;
  float r=radius*mix(.5,1.12,random.w);
  float edge=min(.045,.45*pix*15.*z);
  float l=length(d);
  float glint=.44+.56*sq(.5+.5*sin(phase*1.4));
  float core=1.-smoothstep(max(0.,r-edge),r+edge,l);
  float halo=exp(-dot(d,d)/max(.0001,r*r*14.))*(1.-smoothstep(.1,.155,l));
  return vec2(core,halo)*glint;
}

float lightPulse(vec3 color){
  return smoothstep(.22,.92,max(color.r,max(color.g,color.b)));
}

float breeze(vec2 q,float phase){
  vec2 wind=vec2(phase*.8,.32*sin(phase*.8));
  return .65*noise(q*vec2(5.7,3.1)+wind)+.35*noise(q*vec2(14.,7.)+wind*2.1)-.5;
}

// Oblique drops are streaks travelling in camera space. Each column has
// its own velocity. The mask vanishes before either end reaches a tile edge.
float drizzle(vec2 q,float seed,float depth,float speed){
  vec2 tile=vec2((q.x+.16*q.y)*82.,q.y*5.8)*depth+seed;
  float flow=rnd(vec2(floor(tile.x),seed));
  tile.y-=t*speed*(.7+flow*.55);
  vec2 id=floor(tile);
  vec4 random=texture(seeds,(id+.5)/256.);
  vec2 d=fract(tile)-.5;
  d.x-=(random.g-.5)*.55;
  d.y-=(random.b-.5)*.4;
  float width=.035+pix*depth*32.;
  float sliver=1.-smoothstep(.012,width,abs(d.x));
  float tail=smoothstep(-.19,.035,d.y)*(1.-smoothstep(.035,.049,d.y));
  return sliver*tail*smoothstep(.57,.93,random.r)*(.35+.65*random.a);
}

float rippledLight(vec2 p,float phase){
  // Crossing capillary waves and the oblique crests they highlight.
  float phaseA=p.y*142.+p.x*18.+phase*3.6;
  float phaseB=p.y*211.-p.x*15.-phase*4.3;
  float wave=sin(phaseA+2.*sin(p.x*20.+phase))*.6+cos(phaseB)*.4;
  float glints=noise(p*vec2(29.,134.)+vec2(phase*.77,-phase*2.2));
  return .45*wave+smoothstep(.62,.97,wave*.33+glints*.67);
}

// Curled leaves/petals in front of the subject. Intersect the camera ray
// with each tilted plane, using the projected normal for the warm backlight.
vec3 petals3(vec3 col,vec2 q,float seed,vec3 shade,float drift){
  vec3 ray=normalize(vec3(q,1.45));
  for(int i=0;i<5;i++){
    float index=float(i)+seed;
    float phase=fract(t*(.038+.005*float(i))+index*.618);
    float angle=phase*TAU+index*3.75;
    float depth=1.25+.72*cos(index*2.03)+.10*sin(angle);
    float lateral=sin(index*6.87)*.82+drift*(phase-.5)+.10*sin(angle*2.);
    float y=(phase-.5)*1.3+.045*cos(angle*3.);
    vec3 center=vec3(lateral,y,depth);
    if(length(q-center.xy*(1.45/depth))>.054)continue;
    float spin=angle*2.3;
    vec3 tangent=normalize(vec3(cos(spin),sin(spin),.4*sin(3.*angle)));
    vec3 across=normalize(cross(tangent,vec3(.68*cos(angle),.5*sin(angle),.9)));
    vec3 normal=cross(across,tangent);
    float denom=dot(ray,normal);
    if(abs(denom)<.025)continue;
    vec3 hit=ray*(dot(center,normal)/denom)-center;
    vec2 leaf=vec2(dot(hit,tangent),dot(hit,across))/vec2(.013,.0065);
    float d=length(vec2(leaf.x,leaf.y+.3*leaf.x*leaf.x));
    float edge=clamp(pix*depth*84.,.04,.36);
    float opacity=(1.-smoothstep(1.-edge,1.+edge,d))*smoothstep(.0,.12,phase)*(1.-smoothstep(.85,1.,phase));
    float sheen=abs(dot(normal,normalize(vec3(.45,-.82,.32))));
    vec3 petal=shade*(.64+.45*sheen)+vec3(.16,.11,.08)*max(0.,1.-d);
    col=mix(col,petal,opacity*.77);
  }
  return col;
}
