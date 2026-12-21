// Beads advance at different rates. One large drop gathers tiny beads in
// its wake; each curved surface samples a different part of the foliage.
vec3 rain(vec2 p, float speed, float seed){
  vec2 q=p*vec2(13.,2.9)+seed;
  float x=floor(q.x);
  float k=rnd(vec2(x,seed));
  q.y-=t*speed*(.32+k*.83);
  q.y+=sin(t*1.83+k*53.)*.047;
  vec2 id=floor(q);
  float r=rnd(id);
  vec2 f=fract(q)-.5;
  f.x+=.255*sin(k*12.+r*12.)+.041*sin(p.y*42.+k*42.);
  f.y*=4.48;
  float radius=.049+.109*r;
  f.y*=.83+.1*sin(t+.26*k);
  float d=length(f)/radius;
  float bead=(1.-smoothstep(.84,1.,d))*smoothstep(.33,.66,k);
  float trail=fract(q.y*14.);
  float tiny=(1.-smoothstep(.023,.048,length(vec2(f.x,trail-.5))))*step(f.y,-.22)*smoothstep(.35,.79,k);
  return vec3(f*bead,bead+tiny*.58);
}
vec3 shade(){
  vec2 p=landscape();
  vec2 s=planar(uv);
  vec3 bead=rain(s,.51,7.)+rain(s*1.74,.34,48.);
  vec3 col=photo(p+bead.xy*.24);
  vec2 light=p-vec2(.83,-.17);
  float a=atan(light.y,light.x);
  float shaft=noise(vec2(37.*a+t*.48,8.+t*.2))*.47+noise(vec2(11.*a,t*.14))*.53;
  float dapple=mist(p*vec2(6.,9.)+vec2(t*-.22,sin(t*.42)));
  col*=.82+.35*dapple;
  col+=vec3(.93,1.,.56)*pow(shaft,2.)*exp(-length(light)*1.92)*.86;
  col+=vec3(.97,1.,.84)*bead.z*smoothstep(.03,.116,-bead.y+.24*bead.x)*.84;
  col+=bead.z*.16;
  return col;
}
