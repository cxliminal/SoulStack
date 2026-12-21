// A limited-palette travel print. Mechanical halftones on the mesas,
// a paper tooth, and balloons at three different depths.
float above(float d){return smoothstep(-pix,pix,d);}
float bluff(vec2 p,float w,float h){
  float x=abs(p.x);
  float cap=.75+.25*(1.-smoothstep(-.006,.007,p.x));
  float top=.38*(1.-smoothstep(w*.18,w*.3,x))+.62*(1.-smoothstep(w*.4,w*.6,x));
  float slope=.37*sat(1.-x/(w*1.95));
  return h*(slope+.73*top)*cap;
}
vec3 balloon(vec3 bg,vec2 pos,float radius){
  vec2 p=pos/radius;
  if(abs(p.x)>1. || p.y>1.83 || p.y< -1.)return bg;
  float halfW=sqrt(max(0.,1.-sq(p.y*.78)))*(.95-.35*smoothstep(.0,1.25,p.y));
  float lobes=cos(asin(clamp(p.x/max(.001,halfW),-1.,1.))*10.);
  float shade=sat(.5-p.x*.58);
  vec3 cloth=mix(vec3(.81,.18,.068),vec3(1.,.87,.57),smoothstep(-.1,.1,lobes));
  cloth*=.63+.37*shade;
  float skin=max(abs(p.x)-halfW,abs((p.y-.17)/1.12)-.98-.026*lobes);
  bg=mix(bg,cloth,1.-smoothstep(.0,.045,skin));
  float basket=max(abs(p.x)-.16,abs(p.y-1.63)-.12);
  float cables=max(abs(abs(p.x)+.24*p.y-.527)-.017,abs(p.y-1.38)-.16);
  return mix(bg,vec3(.34,.12,.06),1.-smoothstep(.0,.037,min(basket,cables)));
}
vec3 shade(){
  vec2 p=planar(uv);
  vec2 sun=p-vec2(-.322*ratio,-.223+.036*sin(t*.16));
  vec3 col=mix(vec3(.98,.57,.27),vec3(1.,.875,.601),smoothstep(-.5,.23,p.y));
  col+=vec3(.16,.128,.124)*exp(-3.5*length(sun));
  col=mix(col,vec3(1.,.966,.745),disc(sun,.121));
  float clouds=mist(vec2(p.x*2.25-t*.045,p.y*24.));
  col=mix(col,vec3(1.,.91,.74),smoothstep(.68,.71,clouds)*.84);
  float farY=p.y-.045+.065*sin(p.x*6.1)+.075*noise(p*5.)+.03*noise(p*18.);
  col=mix(col,vec3(.94,.52,.258),above(farY-.035));
  float ridge=bluff(p+vec2(.39*ratio,0.),.178,.25)+bluff(p-vec2(.32*ratio,0.),.143,.173);
  float y=p.y+ridge-.147+noise(p*41.)*.012;
  vec3 ochre=mix(vec3(.96,.44,.196),vec3(.68,.221,.109),smoothstep(.0,.007,cos(p.x*13.+noise(p*2.)*.6)));
  ochre-=.06*step(.93,sin(p.y*221.));
  col=mix(col,ochre,above(y));
  float phase=t*.135;
  float sand=p.y-.208+sin(p.x*3.1+phase)*.065+.02*cos(9.*p.x-.58*phase);
  col=mix(col,vec3(.985,.63,.327),above(sand));
  col=mix(col,vec3(.78,.269,.112),above(p.y-.318+.117*sin(p.x*3.21+2.225-phase*.52)));
  col=mix(col,vec3(.45,.174,.128),above(p.y-.367+.085*sin(p.x*6.52+.31+phase*.4)));
  col=mix(col,vec3(.24,.118,.148),above(p.y-.466+.081*cos(p.x*4.86-1.6+phase*.32)));
  for(int i=0;i<3;i++){
    float k=float(i);
    vec2 a=vec2((fract(t*(.014-.002*k)+.169*k+.733)-.5)*ratio*1.26,-.329+sin(.44*t+k*4.)*.056+.064*k);
    col=balloon(col,p-a,.048-.014*k);
  }
  float dots=sin((p.x+p.y)*412.)*sin((p.x-p.y)*412.);
  return col+grain(uv)*.079-vec3(.043)*step(.69,dots);
}
