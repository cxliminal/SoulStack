// xy is the centre and zw its exact velocity, in screen-height units.
uniform vec4 shoal[3];

float wake(vec2 p,float phase){
  float r=fract(t*.22+phase);
  float d=length(p)-r*.23;
  return exp(-85.*abs(d))*sin(d*337.)*sin(PI*r);
}

vec3 koiSprite(vec3 color,vec2 s,vec4 path,float scale,vec3 tint,float opacity,float phase){
  vec2 heading=normalize(path.zw);
  vec2 side=vec2(-heading.y,heading.x);
  vec2 delta=s-path.xy;
  // Use the same orientation on either side of a vertical tangent. A turn
  // never swaps the image, flips an axis or blends two fish silhouettes.
  vec2 local=vec2(dot(delta,heading),dot(delta,side));
  float perspective=1.+heading.y*.12;
  // An oblique view over the pond. The projected body shortens smoothly
  // while swimming toward or away from the viewer.
  vec2 span=scale*perspective*vec2(2.31-.34*sq(heading.y),1.36);
  vec2 q=local/span+.5;
  if(any(greaterThan(abs(q-.5),vec2(.58,.74))))return color;

  // The body wave travels from the pectoral girdle to the tail. Deform
  // both fins at their roots with a continuous mask, leaving the centreline
  // intact even where the silhouette crosses it.
  float axial=q.x;
  float tail=1.-smoothstep(.08,.63,axial);
  float head=smoothstep(.62,.96,axial);
  float beat=phase*1.23+.21*sin(phase*.27);
  q.y+=sin(beat+axial*7.6)*(.009+.065*tail);
  q.x+=cos(beat*2.+axial*4.)*.009*tail;
  q.y+=sin(beat-1.3)*.017*head;
  float fin=smoothstep(.57,.72,q.x)*(1.-smoothstep(.75,.89,q.x));
  float finBeat=sin(phase*1.48+q.x*8.);
  q.y+=(q.y-.5)*finBeat*fin*.13;
  if(any(greaterThan(abs(q-.5),vec2(.5))))return color;

  float footprint=float(textureSize(fishTex,0).y)/(span.x*canvas.y);
  vec4 texel=textureLod(fishTex,vec2(q.y-.018,1.-q.x),max(0.,log2(footprint)-.15));
  if(texel.a<.001)return color;
  vec3 pigment=texel.rgb/texel.a;
  vec3 base=pigment*mix(vec3(1.),tint,.26);
  vec3 palette=vec3(dot(pigment,vec3(.30,.59,.11)))*tint;
  vec3 detail=mix(base,palette,smoothstep(.74,1.05,tint.b)*.46+.13);
  detail+=vec3(.08,.06,.03)*(.5+.5*finBeat)*fin*.32;
  float mouth=1.-smoothstep(.0,.029,length((q-vec2(.977,.494))*vec2(2.,1.)));
  float breath=smoothstep(.7,1.,sin(phase*1.32))*smoothstep(-.55,.25,sin(phase*.24));
  detail=mix(detail,vec3(.035,.02,.015),mouth*(.16+.52*breath));
  return mix(color,detail,texel.a*opacity);
}

vec3 shade(){
  vec2 s=planar(uv);
  vec2 p=landscape();
  vec3 col=photo(p);
  float ripple=wake(s-vec2(.32*ratio,.16),0.)+wake(s+vec2(.31*ratio,.07),.48);
  float shade=noise(p*vec2(18.,28.)-vec2(t*.12,t*.22));
  float water=smoothstep(.55,.79,col.g)*smoothstep(.39,.68,col.b);
  float size=min(1.,ratio*.9+.38);
  // The smaller carp always passes below the two adults.
  col=koiSprite(col,s,shoal[2],.052*size,vec3(1.08,.76,.34),water*.78,t*3.9+1.35);
  col=koiSprite(col,s,shoal[1],.073*size,vec3(.74,.91,1.02),water*.87,t*4.7+2.9);
  col=koiSprite(col,s,shoal[0],.09*size,vec3(1.04,.84,.62),water*.9,t*4.5);
  col+=vec3(.16,.12,.1)*ripple*water;
  col+=vec3(.075,.064,.055)*water*(shade-.41);
  float caustic=noise(p*vec2(31.,48.)+vec2(t*.12,-t*.17));
  col+=vec3(.34,.56,.45)*smoothstep(.74,.94,caustic)*water*.06;
  return col;
}
