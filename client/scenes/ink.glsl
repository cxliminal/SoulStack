// Varying wing beats across a flock, following a shallow curved flight path.
float bird(vec2 p,float phase,float size){
  vec2 q = p/size;
  float x=abs(q.x);
  float arch=.3*sin(phase)*x + .3*sqrt(x)-.48*x*x;
  float wing=(1.-smoothstep(.84,1.,x))*(1.-smoothstep(.024,.034+pix/size,abs(q.y+arch)));
  return max(wing,disc(p*vec2(1.1,2.),.18*size));
}
vec3 shade(){
  vec2 p=landscape();
  vec3 col=photo(p);
  if(p.y>.29){
    float w=mist(p*vec2(5.,14.)+vec2(t*.135,.55*sin(t*.2)));
    float v=mist(p*vec2(3.,11.)+vec2(t*-.15,31.4));
    float fog=smoothstep(.32,.85,w*.55+v*.45)*smoothstep(.3,.6,p.y);
    col=mix(col,vec3(1.,.97,.91),fog*.72);
    col-=vec3(.095,.077,.062)*smoothstep(.47,.85,p.y)*(.7-fog);
  }
  vec2 s=planar(uv);
  float travel=fract(.765+t*.021);
  float h=-.19+.075*sin(t*.24+.8);
  if(abs(s.y-h)<.19){
    for(int i=0;i<7;i++){
      float k=float(i);
      vec2 offset=vec2((travel-.5)*ratio*1.65-.059*k, h+(mod(k,2.)-.5)*(.041*k)+sin(k+t*.57)*.019);
      col=mix(col,vec3(.14,.13,.115),bird(s-offset,t*4.9+k*1.72,.012+.005*sin(k+1.))*(.82-k*.06));
    }
  }
  return col;
}
