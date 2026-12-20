/** A single nonblocking query per context. Never wait for a GPU timestamp. */
export interface WebglGpuTimer {
  readonly supported: boolean;
  begin(): void;
  end(): void;
  poll(): { durationMs: number; disjoint: boolean } | null;
  dispose(): void;
}

export function createWebglGpuTimer(gl: WebGL2RenderingContext): WebglGpuTimer {
  const extension = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    GPU_DISJOINT_EXT: GLenum;
    TIME_ELAPSED_EXT: GLenum;
  } | null;
  if (!extension || typeof gl.createQuery !== 'function') {
    return { supported: false, begin() {}, end() {}, poll: () => null, dispose() {} };
  }

  let query: WebGLQuery | null = null;
  let active = false;
  let disposed = false;

  const end = () => {
    if (!active || gl.isContextLost()) return;
    gl.endQuery(extension.TIME_ELAPSED_EXT);
    active = false;
  };

  return {
    supported: true,
    begin() {
      if (disposed || query || gl.isContextLost()) return;
      query = gl.createQuery();
      if (!query) return;
      gl.beginQuery(extension.TIME_ELAPSED_EXT, query);
      active = true;
    },
    end,
    poll() {
      if (!query || active || gl.isContextLost()) return null;
      const available = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE);
      const disjoint = Boolean(gl.getParameter(extension.GPU_DISJOINT_EXT));
      if (!available && !disjoint) return null;
      // Disjoint samples are invalid even if the driver later reports a result.
      const elapsedNs = disjoint ? 0 : Number(gl.getQueryParameter(query, gl.QUERY_RESULT));
      gl.deleteQuery(query);
      query = null;
      return Number.isFinite(elapsedNs) ? { disjoint, durationMs: elapsedNs / 1_000_000 } : null;
    },
    dispose() {
      disposed = true;
      if (!query) return;
      if (!gl.isContextLost()) {
        end();
        gl.deleteQuery(query);
      }
      query = null;
    },
  };
}
