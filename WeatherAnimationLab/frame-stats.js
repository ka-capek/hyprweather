// Frame timing for ?perf only; a normal launch never creates this. GPU time comes
// from a timer query, one at a time and read back later, so measuring never stalls.
export function createFrameStats(gl, clock) {
  const extension = () => gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let timer = extension();
  const stats = { rendered: 0, skipped: 0, cpuMs: null, gpuMs: null };
  const smooth = (average, sample) => average === null ? sample : average + (sample - average) * .05;
  let started = 0, query = null, measuring = false, valid = false;

  function collect() {
    if (!query || measuring || !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return;
    if (valid && !gl.getParameter(timer.GPU_DISJOINT_EXT)) {
      stats.gpuMs = smooth(stats.gpuMs, gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
    }
    gl.deleteQuery(query);
    query = null;
  }
  return {
    begin(start = clock()) {
      started = start;
      if (!timer) return;
      collect();
      if (query) return;
      query = gl.createQuery();
      if (!query) return;
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      measuring = true;
    },
    // A skipped frame draws nothing and would only dilute the averages.
    end(rendered) {
      if (measuring) {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        measuring = false;
        valid = rendered;
      }
      stats[rendered ? 'rendered' : 'skipped']++;
      if (rendered) stats.cpuMs = smooth(stats.cpuMs, clock() - started);
    },
    // A pause or an exception can leave a result pending or a query open.
    discard() {
      if (query && !gl.isContextLost()) {
        if (measuring) gl.endQuery(timer.TIME_ELAPSED_EXT);
        gl.deleteQuery(query);
      }
      query = null;
      measuring = false;
    },
    restore() { timer = extension(); },
    read: () => ({ ...stats }),
  };
}
