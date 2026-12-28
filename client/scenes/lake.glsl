// xy in viewport heights. zw hold body length and depth, or the age and
// strength of a pulse imparted to the water by an earlier stroke.
uniform vec4 shoal[3];
uniform vec4 ripples[6];
uniform vec2 directions[6];

float openWater(vec2 p,vec3 plate){
  // The pink petals float above the fish. Near the banks, separate the
  // warmer leaf greens and their shaded edges from the blue-green water.
  float petal=smoothstep(-.035,.012,plate.g-plate.r);
  float bank=max(smoothstep(.61,.74,p.x)*smoothstep(.48,.61,p.y),
                 smoothstep(.72,.9,abs(p.x-.5)*2.));
  float clear=smoothstep(.51,.74,plate.b)*(1.-smoothstep(.136,.179,plate.g-plate.b));
  return petal*mix(1.,clear,bank);
}

// A small crescent peels off on the side the fin pushed. Break up the
// leading edge with the surface slope and let it disperse into open water.
float wake(vec2 s,int index,float size,vec2 slope){
  vec4 pulse=ripples[index];
  vec2 d=(s-pulse.xy)/size;
  float age=pulse.z;
  if(age>=.86||pulse.w<.003||dot(d,d)>.36)return 0.;
  vec2 axis=directions[index];
  vec2 q=vec2(dot(d,axis),dot(d,vec2(-axis.y,axis.x)));
  q+=.016*slope;
  float radius=.055+.39*age;
  float edge=length(q*vec2(1.,.78))-radius;
  float width=.039+.049*age;
  float fan=smoothstep(-.36,.64,q.x/radius);
  float weight=smoothstep(0.,.16,age)*(1.-smoothstep(.19,.86,age));
  return sin(edge*69.)*exp(-sq(edge/width))*weight*pulse.w*fan;
}

vec3 underwater(vec3 col,vec2 s,vec4 fish,float tile,vec2 slope,float sun){
  float depth=fish.w;
  vec2 local=(s-fish.xy)/(1.5*fish.z);
  if(any(greaterThan(abs(local),vec2(.49))))return col;
  float texels=float(textureSize(fishTex,0).y);
  float lod=log2(texels/(1.5*fish.z*canvas.y));
  vec2 q=local+.5+slope*(.0022+.0032*depth);
  vec2 atlas=vec2((q.x+tile)/3.,q.y);
  vec4 carp=textureLod(fishTex,atlas,max(0.,lod-.31+.48*depth));

  // Soft penumbra on the lake bed. A high fish is farther from the bed.
  vec2 shadeUV=atlas-vec2(.012,.052)*(1.-.53*depth);
  float shadow=textureLod(fishTex,shadeUV,5.03-.58*depth).a;
  col*=1.-vec3(.182,.128,.106)*shadow;
  vec3 skin=carp.rgb*(.84+.26*sun);
  skin+=carp.a*vec3(.098,.11,.11)*smoothstep(.85,1.45,sun);
  skin=mix(skin,vec3(.31,.58,.54)*carp.a,.044+.17*depth);
  return col+(skin-col*carp.a)*(.96-.205*depth);
}

vec3 shade(){
  vec2 s=planar(uv), p=landscape();
  vec3 plate=photo(p);
  float water=openWater(p,plate);
  vec2 drift=vec2(t*.12,t*.17);
  float light=noise(p*vec2(17.,27.)-drift);
  float crossed=noise(p*vec2(32.,53.)+vec2(drift.x,-drift.y));
  vec2 slope=vec2(light,crossed)*2.-1.;
  float waves=0.;
  for(int i=0;i<3;i++){
    waves+=wake(s,i*2,shoal[i].z,slope)+wake(s,i*2+1,shoal[i].z,slope);
  }

  // Sunlight focuses along moving ridges. Both the pigment and the
  // highlights are seen through the same surface, including the tail wake.
  float lens=noise(p*vec2(39.,64.)+.58*slope+drift);
  float ridge=abs(lens*.45+light*.35+crossed*.20-.56);
  float caustic=(1.-smoothstep(.0,.068,ridge))*(.25+.75*light);
  vec3 col=plate;
  for(int i=0;i<3;i++){
    col=underwater(col,s,shoal[i],float(i),slope+waves,light+.88*caustic);
  }
  col+=vec3(.071,.058,.045)*(light-.45);
  col+=vec3(.033,.042,.035)*caustic;
  col+=vec3(.112,.098,.079)*waves*(.65+.77*light);
  return mix(plate,col,water);
}
