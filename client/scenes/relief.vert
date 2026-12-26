#version 300 es
precision highp float;
layout(location=0) in float proximity;
uniform vec2 canvas;
uniform vec4 crop;
uniform float t;
uniform vec4 sceneParams;
out vec2 uv;
out vec3 surface;
out vec3 eyeVector;

// Reconstruct the front surface along the original camera rays. Crop and
// perspective use screen-height units, so the material stays attached to the
// sculpture at any aspect ratio. The source is one view, so the camera arc
// is deliberately small and the visual centre stays on the carved figure.
void main(){
  vec2 st=vec2(gl_VertexID % 256,gl_VertexID / 256)/vec2(255.,143.);
  float aspect=canvas.x/canvas.y;
  float focal=1.45;
  uv=(st*crop.zw+crop.xy)/canvas;
  float z=2.88-1.11*proximity;
  surface=vec3((uv-.5)*vec2(aspect,1.)*z/focal,z);
  float phase=t*(.18+.46*sceneParams.y)+sceneParams.x*.55;
  // Give the carving and its plinth a slow, rigid turn about their vertical
  // axis. The far background remains stationary. Only the transition region
  // in the depth field blends between the two spaces.
  float foreground=1.-smoothstep(2.62,2.82,z);
  float yaw=.024*min(aspect,1.)*sin(phase*.82+.6)*foreground;
  vec2 pivot=vec2(0.,2.38);
  surface.xz=pivot+mat2(cos(yaw),sin(yaw),-sin(yaw),cos(yaw))*(surface.xz-pivot);
  vec3 eye=vec3(.056*min(1.,aspect)*sin(phase),.017*sin(phase*.73),.014*cos(phase*.64));
  vec3 forward=normalize(vec3(0.,0.,2.32)-eye);
  vec3 right=normalize(cross(vec3(0.,1.,0.),forward));
  vec3 down=cross(forward,right);
  eyeVector=eye-surface;
  float depth=dot(-eyeVector,forward);
  vec2 xy=vec2(dot(-eyeVector,right)/aspect,dot(eyeVector,down));
  gl_Position=vec4(xy*2.*focal*1.045,(depth-2.3)*.9,depth);
}
