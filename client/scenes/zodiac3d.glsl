// Light the reconstructed front surface in the same space as near and far
// particles. The unmodified source texture stays fixed to that surface.
in vec3 surface;
in vec3 eyeVector;
vec3 shade(){
  int kind=int(sceneParams.x+.5);
  vec2 p=landscape();
  vec2 q=planar(vec2(gl_FragCoord.x/canvas.x,1.-gl_FragCoord.y/canvas.y));
  vec3 base=photo(p);
  float phase=t*sceneParams.y;
  float warmth=sceneParams.w;
  float highlights=lightPulse(base);
  float sky=1.-smoothstep(.3,.72,p.y);
  float nearField=smoothstep(.6,1.,p.y);
  float center=1.-smoothstep(.16,.38,length((p-vec2(.5,.51))*vec2(1.65,1.)));
  float depth=surface.z;
  float air=hazeVolume(q,vec2(.32,-.87),phase,depth);
  float canopy=breeze(q,phase);
  float beam=exp(-sq((p.x+.34*p.y-.73-.072*sin(phase*.85))/.19));
  float flux=(.45+.55*beam)*(.86+canopy*.66+.14*sin(phase*1.5));
  vec3 col=base*(.96+.07*flux+.065*canopy);
  vec3 tint=mix(vec3(.71,.82,1.),vec3(1.,.83,.56),warmth);
  col+=tint*air*(.12+.26*sky)*(.34+.66*flux);
  // The brighter ridges reflect the longer moving band of light. Suppress
  // specular gain in nearly white areas.
  float glint=smoothstep(.52,.85,highlights)*beam*max(0.,canopy+.28);
  col+=tint*glint*.105*(1.-base*.78);

  vec3 geometric=cross(dFdx(surface),dFdy(surface));
  vec3 normal=geometric*inversesqrt(max(dot(geometric,geometric),1.e-20));
  vec3 view=normalize(eyeVector);
  vec3 sun=normalize(vec3(.42*sin(phase*.8),-.7,-1.));
  float specular=pow(sat(dot(normal,normalize(view+sun))),24.);
  col+=tint*specular*center*(.014+.045*highlights);
  vec2 wind=vec2(.011,-.016);
  vec3 motecolor=vec3(1.,.77,.38);
  float density=.095;
  float radius=.032;
  float seed=sceneParams.x+3.5;
  if(kind==0){ // Moonlight catching grain dust
    col+=vec3(.09,.13,.22)*air*(.7+.3*cos(t*.19));
    wind=vec2(.009,-.014);
  }else if(kind==1){ // Low moving mist in the foothills
    float valley=mist(q*vec2(3.,12.)+vec2(-phase,.2))*smoothstep(.12,.65,p.y);
    col=mix(col,vec3(.97,.87,.68),valley*.23*(1.-center));
    wind=vec2(.022,-.006);
  }else if(kind==2 || kind==8){ // Bamboo shadows and forest pollen
    col*=1.+.19*canopy+.075*breeze(q*2.1,phase*1.7);
    col+=vec3(.98,.78,.34)*beam*max(0.,canopy+.25)*.13;
    wind=vec2(.012,.013);
    density=.15;
  }else if(kind==3){ // Osmanthus petals in moonlight
    col=petals3(col,q,seed,vec3(1.,.94,.78),.45);
    motecolor=vec3(.92,.85,1.);
    wind=vec2(-.013,-.016);
  }else if(kind==4){ // Passing ocean of cloud, cool silver rim
    float cloud=density3(vec3(q*vec2(5.,14.)+vec2(-phase*.66,0.),phase*.17));
    col=mix(col,vec3(.69,.85,.98),smoothstep(.45,.82,cloud)*nearField*.30);
    col+=vec3(.09,.29,.26)*air*highlights;
    wind=vec2(.025,-.01);
    motecolor=vec3(.51,1.,.94);
  }else if(kind==5){ // Rain passing the emerald coil
    col+=vec3(.66,.84,.78)*(.16*drizzle(q,3.,1.5,2.1)+.21*drizzle(q,5.,.83,2.9));
    col*=1.+.15*canopy;
    wind=vec2(-.006,.035);
    motecolor=vec3(.73,.91,.82);
  }else if(kind==6){ // Steppe dust blown across the rock
    wind=vec2(.058,-.012);
    float dust=mist(q*vec2(3.,22.)-vec2(phase*1.8,0.));
    col+=vec3(.23,.16,.08)*dust*nearField;
  }else if(kind==7){ // Two distances of falling snow
    wind=vec2(.018,.087);
    motecolor=vec3(.83,.91,1.);
    density=.30;
    radius=.046;
  }else if(kind==9){ // Rising light and distant chimney smoke
    col+=vec3(1.,.47,.14)*(.026+.024*sin(phase*.7))*sky;
    wind=vec2(-.025,.006);
  }else if(kind==10){ // Campfire bounce and sparks
    float fire=.5+.23*sin(t*2.6)+.17*sin(t*4.17)+.1*sin(t*6.5);
    col+=vec3(1.,.38,.1)*fire*(1.-p.x)*(.044+.09*highlights);
    wind=vec2(.019,-.117);
    motecolor=vec3(1.,.51,.15);
    density=.07;
  }else{ // Lotus petals
    col=petals3(col,q,seed,vec3(1.,.68,.73),.32);
    wind=vec2(-.016,.01);
    col+=vec3(.031,.042,.044)*rippledLight(p,phase)*nearField*(1.-center);
  }
  vec2 far=motes(q,wind,2.27,radius,seed,density)*smoothstep(2.17,2.38,depth);
  vec2 mid=motes(q,wind*.85,1.44,radius*1.1,seed+17.,density*.78);
  vec2 front=motes(q,wind*.63,.63,radius*1.12,seed+32.,density*.6);
  vec2 particles=far*.59+mid*.87+front*.65;
  col+=motecolor*dot(particles,vec2(.54,.18));
  return col;
}
