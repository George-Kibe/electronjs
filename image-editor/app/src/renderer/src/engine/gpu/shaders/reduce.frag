#version 300 es
// A tile at 1/u_size of its size, for zoomed-out views (docs/02 §5.2): each pixel is the average of a square of the
// tile's, premultiplied. That is the box filter of generateMipmap, so a small tile looks like the mipmap of a full one.
// CPU reference: reduceTile (tiles/reduce.ts).
precision highp float;
uniform sampler2D u_tile; // straight alpha
uniform int u_size;
out vec4 o_color;

void main() {
  ivec2 origin = ivec2(gl_FragCoord.xy) * u_size;
  vec4 sum = vec4(0.0);
  for (int y = 0; y < u_size; y++)
    for (int x = 0; x < u_size; x++) {
      vec4 c = texelFetch(u_tile, origin + ivec2(x, y), 0);
      sum += vec4(c.rgb * c.a, c.a);
    }
  o_color = sum / float(u_size * u_size);
}
