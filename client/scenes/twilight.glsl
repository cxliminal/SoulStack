float stars(vec2 q,float z){
  q*=z;
  vec2 id=floor(q);
  vec2 f=fract(q);
  float r=rnd(id);
  float mask=smoothstep(.86,1.,r);
  vec2 pos=vec2(rnd(id+9.),rnd(id+75.))*.78+.11;
  float w=length(f-pos);
  return mask*(1.-smoothstep(0.,.037+pix*z,w))*(.57+.43*sin(t*(.92+r)+r*114.));
}
vec3 curtain(vec2 p,float amp,float phase){
  float x=p.x*5.+phase+.26*t;
  float sw=.26*sin(1.2*x+t*.16)+.16*sin(x*2.6-t*.4)+.064*sin(x*4.1);
  float base=.3+amp*sw;
  float h=base-p.y;
  float rays=noise(vec2(x*12.+t*.26,phase+sw*6.))*.65+noise(vec2(x*50.,6.+t*.28))*.35;
  float folded=smoothstep(-.05,.04,h)*exp(-max(h,0.)*8.)*(.18+.96*rays);
  float glow=exp(-abs(h)*11.);
  vec3 teal=vec3(.06,.93,.69);
  vec3 violet=vec3(.59,.24,.82);
  vec3 color=mix(teal,violet,smoothstep(.01,.15,h+sw*.07+.043*sin(x)));
  return color*(.74*folded+.14*glow)*(.6+.38*sin(x+phase*6.));
}
vec3 shade(){
  vec2 p=landscape();
  vec2 q=planar(uv);
  float sky=1.-smoothstep(.31,.51,p.y);
  float water=smoothstep(.54,.57,p.y)*(1.-smoothstep(.49,.85,p.x+.055*sin(p.y*14.)));
  vec3 base=photo(p);
  vec3 col=base*vec3(.65,.61,.77);
  if(sky>.0){
    float star=stars(q,53.)+.55*stars(q-.26,96.);
    float k=fract(t*.088+.44);
    vec2 head=vec2(.54*ratio-k*1.02,-.39+k*.42);
    vec2 meteor=turn(.39)*(q-head);
    float streak=line(meteor.y,.00084)*smoothstep(-.001,.002,meteor.x)*(1.-smoothstep(.002,.18,meteor.x));
    star+=streak*smoothstep(.03,.13,k)*(1.-smoothstep(.33,.59,k))*.94;
    vec3 light=curtain(p,.38,.01)+.53*curtain(p,.29,3.1);
    col+=sky*(light+vec3(.88,.9,1.)*star);
  }
  if(water>.0){
    float ripple=noise(p*vec2(16.,130.)+vec2(0.,-t*.56));
    vec3 tint=curtain(vec2(p.x,1.05-p.y+.125*ripple),.33,.01)*.75;
    col+=water*(tint*(.18+ripple)+vec3(.09,.105,.16)*ripple);
  }
  return col;
}
