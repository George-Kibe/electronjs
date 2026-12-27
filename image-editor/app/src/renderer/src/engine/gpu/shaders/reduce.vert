#version 300 es
// One triangle over the whole target, without vertex data: whatever is being drawn keeps its buffers.
void main() {
  gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
}
