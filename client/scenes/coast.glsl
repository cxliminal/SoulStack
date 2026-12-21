vec3 shade(){
  vec2 p=landscape();
  vec3 col=photo(p);
  // Preserve the shapes of the printed parasols and cliffs.
  float sea=smoothstep(.13,.53,col.g-col.r)*smoothstep(.4,.46,p.y);
  vec2 water=p*vec2(7.,80.);
  water+=vec2(t*.72,t*-.44);
  float fleck=noise(water+noise(water*.52+7.)*.45);
  float light=smoothstep(.84,.89,fleck)*(.5+.5*sin(p.x*14.+p.y*30.+t*2.1));
  col=mix(col,vec3(.98,.96,.73),light*sea*.97);
  col+=sea*vec3(.018,.069,.059)*sin(p.x*4.+p.y*27.-t*1.6);
  // Glints in the printed paper and gentle travelling cloud bands.
  float cloud=noise(p*vec2(5.,42.)+vec2(t*-.22,0.));
  float sky=smoothstep(.62,.9,col.g)*smoothstep(.69,.95,col.r)*(1.-smoothstep(.27,.398,p.y));
  col=mix(col,vec3(1.,.99,.87),sky*smoothstep(.69,.725,cloud)*.33);
  float shade=sin(p.x*13.+t*.81+p.y*7.);
  col+=shade*.043*vec3(.72,.72,1.)*smoothstep(.035,.4,col.b-col.r);
  return col;
}
