#version 300 es
precision highp float;
out vec2 uv;
void main(){
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  gl_Position=vec4(c * 2. - 1.,0.,1.);
  uv=vec2(c.x,1.-c.y);
}
