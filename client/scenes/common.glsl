#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform vec2 canvas;
uniform float t;
uniform sampler2D paint;
uniform sampler2D seeds;
uniform vec4 crop;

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
vec3 photo(vec2 p){return texture(paint,p).rgb;}
vec2 planar(vec2 p){return (p-.5)*vec2(ratio,1.);}
vec2 landscape(){return (uv*canvas-crop.xy)/crop.zw;}
float line(float d,float thickness){return 1.-smoothstep(thickness,thickness+pix,abs(d));}
float disc(vec2 p,float radius){return 1.-smoothstep(radius-pix,radius+pix,length(p));}
vec3 shade();
void main(){
  vec3 col=shade();
  outColor=vec4(col + grain(uv)*.006,1.);
}
