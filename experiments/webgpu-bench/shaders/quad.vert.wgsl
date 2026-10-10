struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec4<f32>,
};

struct Instance {
  @location(0) offset: vec3<f32>,
  @location(1) color: vec4<f32>,
};

@vertex
fn main(@builtin(vertex_index) vid: u32, inst: Instance) -> VSOut {
  var v = array<vec2<f32>, 6>(
    vec2<f32>(-0.01, -0.01),
    vec2<f32>( 0.01, -0.01),
    vec2<f32>(-0.01,  0.01),
    vec2<f32>( 0.01, -0.01),
    vec2<f32>( 0.01,  0.01),
    vec2<f32>(-0.01,  0.01)
  );
  var out: VSOut;
  out.pos = vec4<f32>(v[vid] + inst.offset.xy, inst.offset.z, 1.0);
  out.color = inst.color;
  return out;
}