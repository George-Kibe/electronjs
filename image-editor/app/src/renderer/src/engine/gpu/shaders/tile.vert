#version 300 es
// Draws one 256×256 tile quad at its document position (docs/02 §5.2).
in vec2 a_unit;
uniform vec2 u_tileOrigin; // document px
uniform float u_tileSize;
uniform mat3 u_docToClip;
uniform mat3 u_transform; // Free Transform preview (FR-TRF-04); identity otherwise
out vec2 v_uv;

void main() {
  // A perspective (Distort, FR-TRF-05) leaves w ≠ 1. The position stays homogeneous (u_docToClip is affine,
  // so it keeps w): the GPU interpolates the tile's coordinates perspective-correctly and clips what lies
  // beyond the horizon (w ≤ 0) without a division here. Affine transforms have w = 1, as before.
  vec3 p = u_transform * vec3(u_tileOrigin + a_unit * u_tileSize, 1.0);
  v_uv = a_unit;
  vec3 clip = u_docToClip * p;
  gl_Position = vec4(clip.xy, 0.0, clip.z);
}
