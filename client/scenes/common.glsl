#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform vec2 canvas;
uniform float t;
uniform sampler2D paint;
uniform sampler2D seeds;
uniform sampler2D fishTex;
uniform vec4 crop;
uniform float filmMix;
// Small, per-scene controls keep the shared finishing pass consistent while
// allowing a cool night scene and a warm paper scene to retain their identity.
uniform vec4 cinema;
uniform vec4 sceneParams;
uniform vec4 sceneA;
uniform vec4 sceneB;

#define PI 3.14159265
#define TAU 6.28318531
#define ratio (canvas.x/canvas.y)
#define pix (1./canvas.y)
float sat(float n){return clamp(n,0.,1.);}
float sq(float n){return n*n;}
mat2 turn(float a){float s=sin(a),c=cos(a);return mat2(c,s,-s,c);}
float rnd(vec2 p){return texture(seeds,(floor(p)+.5)/256.).r;}
float grain(vec2 p){return rnd(p*canvas)-.5;}
float noise(vec2 p){
  vec2 f=fract(p);
  f=f*f*(3.-2.*f);
  return texture(seeds,(floor(p)+f+.5)/256.).g;
}
float mist(vec2 p){
  return .53*noise(p)+.27*noise(p*2.12+7.1)+.14*noise(p*4.51+12.)+.06*noise(p*9.1);
}
vec3 photo(vec2 p){
  // A restrained lens split makes bright edges feel optically captured. The
  // offset is deliberately sub-pixel at normal desktop sizes so fine artwork
  // stays crisp while highlights gain a little photographic depth.
  vec2 axis=p-.5;
  float edge=dot(axis,axis)*.00135;
  vec3 result;
  result.r=texture(paint,p+axis*edge).r;
  result.g=texture(paint,p).g;
  result.b=texture(paint,p-axis*edge).b;
  return result;
}
vec2 planar(vec2 p){return (p-.5)*vec2(ratio,1.);}
vec2 landscape(){return (uv*canvas-crop.xy)/crop.zw;}
float line(float d,float thickness){return 1.-smoothstep(thickness,thickness+pix,abs(d));}
float disc(vec2 p,float radius){return 1.-smoothstep(radius-pix,radius+pix,length(p));}
vec3 filmic(vec3 color){
  color=max(color,vec3(0.));
  vec3 base=clamp(color,0.,1.);
  // ACES-like shoulder, followed by a gentle contrast lift. This keeps the
  // scene readable through translucent glass instead of clipping highlights.
  vec3 mapped=color*(2.51*color+.03)/(color*(2.43*color+.59)+.14);
  color=mix(base,mapped,filmMix);
  float luma=dot(color,vec3(.2126,.7152,.0722));
  color=mix(vec3(luma),color,cinema.x);
  vec3 tint=mix(vec3(1.),mix(vec3(1.04,.98,.93),vec3(.93,.97,1.06),cinema.y),.08);
  color*=tint;
  return pow(clamp(color,0.,1.),vec3(.965));
}
vec3 cinematic(vec3 color){
  vec2 p=(uv-.5)*vec2(ratio,1.);
  float d=length(p);
  float vignette=1.-cinema.z*smoothstep(.28,.88,d);
  float halation=smoothstep(.72,.98,dot(color,vec3(.299,.587,.114)));
  color=filmic(color);
  // Warm halation is kept below the level where it can tint text through the
  // glass. It only catches the brightest edges of the painted scene.
  color+=halation*cinema.w*.018*vec3(1.,.42,.18);
  return clamp(color*vignette,0.,1.);
}
vec3 shade();
void main(){
  vec3 col=shade();
  col=cinematic(col);
  // Fine dither is applied after tone mapping to avoid banding in gradients.
  outColor=vec4(clamp(col + grain(uv)*.004,0.,1.),1.);
}
