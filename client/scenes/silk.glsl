// A set of folds advects over a billowing surface. The transverse sheen
// and the narrow tangent highlights move at different speeds.
vec3 shade(){
  vec2 p=turn(-.55+.1*sin(t*.17))*planar(uv);
  float s=t*.36;
  p.x+=.105*sin(4.3*p.y+s)+.09*cos(3.*p.x-1.2*s);
  p.y+=.17*sin(3.7*p.x-.85*s)+.14*cos(5.6*p.x+2.1*p.y+.51*s);
  float a=p.y+.21*sin(p.x*2.9+.2*s)+.094*sin(5.*p.y*.8+p.x*3.1-s);
  float f=15.*a+1.45*cos(5.9*p.x+1.2*s)+1.3*s;
  f+=.26*sin(19.*p.x+2.1*f*.38+.37*s);
  float swell=.52+.48*sin(f);
  float highlight=pow(sat(.5+.5*sin(f-.32)),5.);
  float valley=pow(sat(.5+.5*cos(f*2.1+p.y*4.+s)),5.);
  float light=sat(.5+.34*sin(3.4*p.y+1.3*s)+.24*cos(6.7*p.x-.57*s));
  float weave=sin((p.x+.07*sin(3.*p.y))*1224.)*.011;
  vec3 shadow=vec3(.106,.009,.055);
  vec3 satin=mix(vec3(.37,.009,.088),vec3(.84,.065,.178),light);
  vec3 edge=mix(vec3(.62,.06,.19),vec3(1.,.47,.398),light);
  vec3 col=mix(shadow,satin,swell*.91);
  col=mix(col,edge,highlight*.67);
  col+=vec3(1.,.52,.46)*valley*highlight*.23;
  col+=vec3(.093,.027,.056)*sq(light);
  return col+weave*.43+grain(uv)*.035;
}
