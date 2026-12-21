float filaments(vec2 p,float k,float dir){
  float phase=dir*t*.25+k;
  float axis=p.x+.27*sin(phase*.61);
  float crest=.123*sin(axis*3.3+phase)+.047*cos(p.x*5.53-.6*phase);
  float base=.17+.125*cos(p.x*2.68-phase*.75)+crest;
  float spread=.11+.112*cos(p.x*4.32+phase)+.18*cos(p.x*2.5+phase*.41);
  // Start and end of a continuous family of parameterized strands.
  float j=(p.y-base)/max(.013,abs(spread));
  if(j<0.||j>1.) return 0.;
  float a=pow(j,.64)*34.;
  float grad=clamp(fwidth(a),.018,1.);
  float thin=1.-smoothstep(.035,.08+grad*.66,abs(fract(a)-.5));
  float sheen=.52+.49*cos(p.x*4.96+j*2.56-phase);
  return mix(thin,.35,smoothstep(.6,1.,grad))*(.54+.46*sin(PI*j))*(.25+.75*sheen);
}
vec3 shade(){
  vec2 p=planar(uv);
  float time=t*.22;
  vec2 q=p-vec2(-.31*ratio+.035*cos(time),-.222+.058*sin(time));
  float radius=min(.15,.165*ratio);
  float d=length(q)-radius;
  float light=sat(.5+.5*dot(normalize(q),vec2(cos(time),sin(time))));
  float bg=.054+.075*noise(p*1.84+time*.24);
  bg+=.27*exp(-max(0.,d)*13.)*(.025+pow(light,4.));
  float corona=pow(light,9.)+.05;
  float glow=exp(-abs(d)*95.)*corona;
  float core=.026+.045*pow(sat(length(q)/radius),5.);
  float sphere=mix(core,bg,smoothstep(-pix,pix,d));
  sphere+=glow*.47+line(d,.0008)*corona*.91;
  vec2 a=turn(-.31+.08*sin(time*.65))*p;
  float thread=filaments(a,.0,1.);
  float thread2=filaments(a*vec2(1.,-1.)+vec2(.37,.41),1.74,-1.);
  float v=sphere+.75*thread+thread2*.49;
  return mix(vec3(.91,.947,1.),vec3(1.),sat(v))*v+grain(uv)*.024;
}
