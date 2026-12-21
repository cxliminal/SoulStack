// Two small carp. Local x runs from the tail fork to the nose.
// The spine bends progressively towards the tail while the head leads.
vec3 koi(vec3 color,vec2 p,float phase,float scale,vec3 spots){
  vec2 q=p/scale;
  if(abs(q.x)>1.6||abs(q.y)>.8)return color;
  float tail=sat((1.-q.x)*.52);
  q.y+=sin(phase+q.x*3.)*tail*tail*.52;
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
  patternColor*=1.-y*.96;
  patternColor=mix(patternColor,vec3(.12,.2,.18),1.-smoothstep(.022,.044,length(vec2(x-.78,y-.125))));
  return mix(color,patternColor,body*.9);
}
float wake(vec2 p,float phase){
  float r=fract(t*.22+phase);
  float d=length(p)-r*.23;
  return exp(-85.*abs(d))*sin(d*337.)*sin(PI*r);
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
  col=mix(col,fish,water);
  col+=vec3(.16,.12,.1)*ripple*water;
  col+=vec3(.075,.064,.055)*water*(shade-.41);
  return col;
}
