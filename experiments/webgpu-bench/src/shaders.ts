/**
 * WebGPU shader sources, as TypeScript string literals.
 *
 * They live in the source rather than in `public/shaders/*.wgsl` for one reason:
 * a `.wgsl` file is fetched at runtime, which puts a network dependency in the
 * module's critical path and an invisible one in a test. A string is part of the
 * bundle, so `tsc` sees it and `vitest` can hand it to a double.
 *
 * The vertex and fragment modules each declare their own `VertexOut`: WGSL does
 * not share types across modules, so a single declaration would compile in one
 * place and fail in the other.
 */
export const quadVertexWgsl = `
struct VertexOut {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) colour: vec4<f32>,
};

struct Instance {
  @location(0) offset: vec3<f32>,
  @location(1) colour: vec4<f32>,
};

const QUAD_EXTENT: f32 = 0.005;

@vertex
fn main(@builtin(vertex_index) vertex_index: u32, instance: Instance) -> VertexOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-QUAD_EXTENT, -QUAD_EXTENT),
    vec2<f32>( QUAD_EXTENT, -QUAD_EXTENT),
    vec2<f32>(-QUAD_EXTENT,  QUAD_EXTENT),
    vec2<f32>(-QUAD_EXTENT,  QUAD_EXTENT),
    vec2<f32>( QUAD_EXTENT, -QUAD_EXTENT),
    vec2<f32>( QUAD_EXTENT,  QUAD_EXTENT),
  );

  var out: VertexOut;
  let corner = corners[vertex_index];
  out.clip_position = vec4<f32>(instance.offset.x + corner.x, instance.offset.y + corner.y, instance.offset.z, 1.0);
  out.colour = instance.colour;
  return out;
}
`;

export const quadFragmentWgsl = `
struct VertexOut {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) colour: vec4<f32>,
};

@fragment
fn main(in: VertexOut) -> @location(0) vec4<f32> {
  return in.colour;
}
`;
