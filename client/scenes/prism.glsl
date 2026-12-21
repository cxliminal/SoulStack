// Polished curved acrylic: a broad transmitted colour with a denser
// dispersed band at the edge. Different layers follow independent orbits.
vec3 acrylic(vec3 bg,vec2 p,float a,float r){
  vec2 q=turn(a*.56+sin(t*.17+a)*.35)*p;
  float w=t*.27+a;
  q.y+=.12*sin(4.8*q.x+w)+.08*cos(3.5*q.y-w*.56);
  q.x+=.11*sin(2.54*q.y+1.72*w);
  vec2 at=q*vec2(.68,1.14);
  float d=length(at)-r;
  float angle=atan(at.y,at.x);
  float spread=.23+.105*sin(angle*3.+w)+.084*cos(angle+w*.46);
  float z=abs(d)/spread;
  float rim=abs(z-1.);
  float fresnel=exp(-12.*rim);
  vec3 shifted=.7+.27*cos(8.*z+angle*3.+w+vec3(.2,2.1,4.3));
  float sheen=sat(.5+.5*cos(angle*4.-w*.76+z*1.56));
  float bands=sin(d*33.+angle*2.)*.5+.5;
  vec3 tint=mix(vec3(.38,.64,.97),vec3(.99,.76,.93),bands);
  tint=mix(tint,shifted,.25+.46*sheen);
  tint+=fresnel*(.5+.41*sin(rim*123.-3.*angle+w));
  tint=mix(tint,vec3(1.),pow(sheen,3.)*.52);
  float shadow=exp(-rim*8.)*(1.-sheen);
  vec3 col=mix(bg,tint,(.6+.28*sheen)*(1.-smoothstep(.985,1.008,z)));
  col+=fresnel*vec3(.18,.16,.21)-vec3(.16,.16,.09)*shadow;
  col+=vec3(.4,.4,.47)*line((z-1.)*spread,.0012)*(.35+.65*sheen);
  return col;
}
vec3 shade(){
  vec2 p=planar(uv);
  vec3 col=mix(vec3(.87,.93,1.),vec3(1.,.87,.82),sat(uv.x+.24*sin(t*.21+uv.y*3.)));
  col=acrylic(col,p-vec2(.36,-.24),2.07,.55);
  col=acrylic(col,p+vec2(.42,.26),.6,.48);
  col=acrylic(col,p-vec2(.16,.6),4.,.39);
  return col+grain(uv)*.022;
}
