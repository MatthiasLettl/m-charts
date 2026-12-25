/** Compiles and links a program, or throws with the messages of the compiler. */
export function createWebglProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const program = gl.createProgram();
  const shaders = ([[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const).map(([type, source]) => {
    const shader = gl.createShader(type);
    if (shader === null || program === null) throw new Error('The WebGL2 shaders could not be created.');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  const isLinked = gl.getProgramParameter(program, gl.LINK_STATUS) as boolean;
  const log = isLinked ? '' : [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)].filter(Boolean).join('\n');
  for (const shader of shaders) gl.deleteShader(shader);
  if (isLinked) return program;
  gl.deleteProgram(program);
  throw new Error(`The WebGL2 shaders failed: ${log}`);
}
