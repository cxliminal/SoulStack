#version 300 es
precision highp float;
layout(location=0) in vec3 rest;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 st;
layout(location=3) in vec2 part;
uniform vec4 spine[33]; // xy centre, zw forward tangent, nose to tail
uniform vec4 swim;      // signed trunk load, effort, course bend, breathing phase
uniform vec2 fins;      // inside pectoral braking, deflection across the caudal fin
out vec2 skin;
out vec3 surface;
out vec3 anatomy;
flat out float partType;
out float finRay;

void main(){
  float scull=swim.x, effort=swim.y, steer=swim.z;
  float s=rest.x, x=rest.y, z=rest.z;
  float type=abs(part.x), ray=part.y;
  float banked=.095*steer+.127*fins.x;
  float roll=banked*(1.-.63*smoothstep(.52,.95,s))-.082*scull;
  vec3 n=normal;
  if(type==0.){
    // Operculum expands slightly behind the eyes. The hard skull stays still.
    float gills=smoothstep(.105,.17,s)*(1.-smoothstep(.17,.235,s));
    x*=1.+.021*gills*sin(swim.w*1.5);
    s+=.0025*(1.-smoothstep(.0,.035,s))*sin(swim.w*1.5+.7);
  }else if(type<2.5){
    float side=sign(part.x), rear=type-1.;
    // The inside fin catches the water ahead of a bend. The far side
    // feathers back, then opens gradually while the tail is coasting.
    float paddle=swim.w-1.36*rear-.87*ray+side*(.85+1.4*steer);
    float reach=smoothstep(-.7,.88,sin(paddle));
    float hold=side*(.19*steer+.48*fins.x);
    float sweep=.28+.22*effort-(.17+.13*(1.-effort))*reach-hold;
    sweep=mix(sweep,.27+.12*effort-.093*reach-.09*side*scull,rear);
    float lift=.34+.28*cos(paddle-.61)+.16*rear-.32*hold;
    float hinge=mix(.211,.485,rear), root=mix(.068,.043,rear);
    vec2 arm=vec2(s-hinge,abs(x)-root);
    float a=clamp(sweep,-.37,.77)*ray;
    arm=mat2(cos(a),-sin(a),sin(a),cos(a))*arm;
    s=hinge+arm.x;
    x=side*(root+arm.y*cos(lift));
    z-=arm.y*sin(lift);
    n=vec3(-sin(a),side*sin(lift),cos(lift));
  }else if(type==3.){
    // Koi have a vertical caudal blade. Seen from above, its two lobes
    // nearly overlap on a glide. A loaded fin cups and shows more area,
    // then the unsupported rays trail the stalk on the return.
    float flex=fins.y;
    float fan=1.336-.22*flex*flex-.12*effort+.105*scull+.064*steer;
    fan=clamp(fan,.84+roll,1.46+roll);
    float span=z;
    float edge=smoothstep(.01,.113,abs(span));
    float cup=(.035*flex-.012*scull+.005*steer)*ray*ray;
    float lower=smoothstep(.0,.09,-span);
    s-=.029*lower*ray*ray*(1.-.65*effort);
    x=span*cos(fan)+cup*(edge-.18);
    z=span*sin(fan);
    n=vec3(.2*flex*ray,-sin(fan),cos(fan)+cup*16.*sign(span));
  }else if(type==5.){
    x+=.008*ray*ray*sin(swim.w-.7*ray);
  }
  const int last=spine.length()-1;
  float k=clamp(s,0.,1.)*float(last);
  int i=min(last-1,int(k));
  vec4 joint=mix(spine[i],spine[i+1],k-float(i));
  vec2 forward=normalize(joint.zw);
  vec2 across=vec2(-forward.y,forward.x);
  mat2 bank=mat2(cos(roll),-sin(roll),sin(roll),cos(roll));
  vec2 offset=bank*vec2(x,z);
  n.yz=bank*n.yz;
  vec2 point=joint.xy+across*offset.x;
  gl_Position=vec4(point*(2./1.5),-offset.y*4.,1.);
  skin=st;
  surface=normalize(vec3(forward*n.x+across*n.y,n.z));
  anatomy=rest;
  partType=type;
  finRay=ray;
}
