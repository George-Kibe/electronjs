#version 300 es
// Draws one 256×256 tile quad at its document position (docs/02 §5.2).
in vec2 a_unit;
uniform vec2 u_tileOrigin; // document px
uniform float u_tileSize;
uniform mat3 u_docToClip;
uniform mat3 u_transform; // Free Transform preview (FR-TRF-04); identity otherwise
out vec2 v_uv;

void main() {
  // A perspective (Distort, FR-TRF-05) leaves w ≠ 1: the position goes out in homogeneous form, so the GPU
  // interpolates the tile's coordinates perspective-correctly. Affine transforms have w = 1, as before.
  vec3 p = u_transform * vec3(u_tileOrigin + a_unit * u_tileSize, 1.0);
  v_uv = a_unit;
  vec3 clip = u_docToClip * vec3(p.xy / p.z, 1.0);
  gl_Position = vec4(clip.xy * p.z, 0.0, p.z);
}
