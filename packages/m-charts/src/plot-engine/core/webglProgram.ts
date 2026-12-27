/** From KHR_parallel_shader_compile. */
const COMPLETION_STATUS = 0x91b1;

/** A program that the browser builds beside the page, if it can. */
export interface PendingWebglProgram {
  dispose(): void;
  /** Waits for the program, or throws with the messages of the compiler. */
  finish(): WebGLProgram;
  isReady(): boolean;
}

/** Compiles and links a program without waiting for it. `outputs` of the vertices can go to a buffer. */
export function startWebglProgram(
  gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string, outputs: readonly string[] = [],
): PendingWebglProgram {
  const isParallel = gl.getExtension('KHR_parallel_shader_compile') !== null;
  const program = gl.createProgram();
  const shaders = ([[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const).map(([type, source]) => {
    const shader = gl.createShader(type);
    if (shader === null || program === null) throw new Error('The WebGL2 shaders could not be created.');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  if (outputs.length > 0) gl.transformFeedbackVaryings(program, outputs, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  return {
    dispose() {
      for (const shader of shaders) gl.deleteShader(shader);
      gl.deleteProgram(program);
    },
    finish() {
      const isLinked = gl.getProgramParameter(program, gl.LINK_STATUS) as boolean;
      const log = isLinked ? '' : [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)].filter(Boolean).join('\n');
      for (const shader of shaders) gl.deleteShader(shader);
      if (isLinked) return program;
      gl.deleteProgram(program);
      throw new Error(`The WebGL2 shaders failed: ${log}`);
    },
    isReady: () => !isParallel || gl.getProgramParameter(program, COMPLETION_STATUS) !== false,
  };
}

/** Compiles and links a program, or throws with the messages of the compiler. `outputs` of the vertices can go to a buffer. */
export function createWebglProgram(
  gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string, outputs: readonly string[] = [],
): WebGLProgram {
  return startWebglProgram(gl, vertexSource, fragmentSource, outputs).finish();
}
