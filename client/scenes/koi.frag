#version 300 es
precision highp float;
uniform sampler2D scales;
uniform float variety;
in vec2 skin;
in vec3 surface;
in vec3 anatomy;
flat in float partType;
in float finRay;
out vec4 result;

void main(){
  vec4 ink=texture(scales,skin);
  vec3 pigment=ink.rgb/max(.01,ink.a);
  float s=anatomy.x;
  float red=smoothstep(.12,.72,pigment.r-pigment.g);
  float luma=dot(pigment,vec3(.3,.58,.12));
  vec3 n=normalize(surface);
  vec3 light=normalize(vec3(-.36,-.53,.86));
  float diffuse=max(0.,dot(n,light));
  float glint=pow(max(0.,dot(n,normalize(light+vec3(0,0,1)))),28.);
  // Three coats, all retaining highlights and scales from the original skin.
  if(variety==1.){
    float cap=1.-smoothstep(.12,.19,s);
    vec3 pearl=mix(vec3(.90,.945,.96),vec3(.15,.19,.215),red);
    pearl*=.29+.81*luma;
    pigment=mix(pearl,pigment,cap);
  }else if(variety==2.){
    vec3 gold=mix(vec3(.91,.39,.026),vec3(1.,.83,.34),smoothstep(.30,.91,luma));
    pigment=mix(pigment,gold*(.64+.52*luma),.8);
  }
  vec3 color=pigment*(.72+.36*diffuse)+vec3(.019,.042,.051)*(1.-n.z);
  color+=vec3(1.,.94,.8)*glint*(.042+.084*red);
  float alpha=1.;
  if(partType==4.){
    float iris=length((vec2(s,anatomy.z)-vec2(.094,.022))/vec2(.015,.014));
    color=mix(vec3(.03,.042,.039),vec3(.50,.29,.08),smoothstep(.6,.86,iris));
    color+=vec3(.85,.92,1.)*glint;
  }else if(partType==5.){
    color=vec3(.58,.36,.19);
    alpha=.87-.51*finRay;
  }else if(partType>0.){
    float thin=smoothstep(.05,1.,finRay);
    alpha=mix(.99,partType>2.5 ? .69 : .63,thin)*smoothstep(.015,.42,ink.a);
    // Light across the flexible rays stays attached as each fin folds.
    float ray=partType>2.5 ? anatomy.z/(.019+.094*pow(finRay,1.64)) :
      atan(s-.207,abs(anatomy.y)-.064);
    float striae=.037*sin(ray*46.)+.022*cos(ray*89.);
    vec3 membrane=variety==1. ? vec3(.31,.39,.425):vec3(.59,.45,.30);
    color=mix(color,membrane,thin*.44)+striae*thin;
  }
  result=vec4(color*alpha,alpha);
}
