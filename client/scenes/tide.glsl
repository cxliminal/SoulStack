// The surface is still at the horizon. Long waves carry short cross-ripples
// and specular lines in the foreground. The mountain silhouette stays sharp.
vec3 shade(){
  vec2 p=landscape();
  float depth=sat((p.y-.411)/.589);
  if(depth<=.0){
    vec3 sky=photo(p);
    vec2 q=p*vec2(4.,12.);
    float haze=mist(q+vec2(-t*.075,0.))*.95+.05;
    float air=(1.-smoothstep(.185,.41,p.y))*smoothstep(.25,.44,sky.b);
    sky+=vec3(.16,.105,.092)*(haze-.35)*air;
    return sky;
  }
  float z=sqrt(depth);
  vec2 q=vec2(p.x*8.,z*19.);
  float tick=t*.88;
  float a=sin(q.y*1.24+q.x-tick*1.45);
  float b=sin(q.y*2.7-q.x*1.55+tick*1.73+a*.35);
  float c=sin(q.y*4.9+q.x*2.3-tick*2.05);
  vec2 r=p*vec2(16.,96.);
  float small=noise(r+vec2(tick*.35,-tick*1.21));
  vec2 displacement=vec2(.008*b+.003*a,.013*a+.005*b+.0018*c+.002*(small-.5));
  vec3 water=photo(p+displacement*depth);
  float light=noise(vec2(p.x*24.,z*122.)+vec2(tick*1.3,-tick*2.3));
  float sparkle=smoothstep(.75,.96,light*.68+small*.32);
  float reflection=exp(-sq((p.x-.32-.055*a)*3.0));
  float crest=smoothstep(.87,1.,a*.42+b*.33+c*.25);
  water*=.99+.048*(a+c*.55);
  water+=vec3(.96,.73,.59)*sparkle*(.14+.73*reflection)*(1.-.71*depth);
  water+=vec3(.18,.34,.4)*crest*depth*.6;
  return water;
}
