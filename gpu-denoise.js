/* Optional WebGL2 export denoise. The existing CPU filter remains the fallback. */
(() => {
  let engine;
  let unavailable = false;
  let status = { used: false, reason: 'Not used yet', renderer: '' };
  const vertex = `#version 300 es
    void main() {
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;
  const fragment = `#version 300 es
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    uniform sampler2D photo;
    uniform float amount;
    out vec4 result;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      ivec2 size = textureSize(photo, 0);
      vec4 center = texelFetch(photo, p, 0);
      if (p.x == 0 || p.y == 0 || p.x == size.x - 1 || p.y == size.y - 1) {
        result = center;
        return;
      }
      vec3 rgb = center.rgb * 255.0;
      const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
      float centerLuma = dot(rgb, luma);
      vec3 total = rgb;
      float weight = 1.0;
      float threshold = 18.0 + amount * 1.6;
      for (int oy = -1; oy <= 1; ++oy) {
        for (int ox = -1; ox <= 1; ++ox) {
          if (ox == 0 && oy == 0) continue;
          vec3 neighbor = texelFetch(photo, p + ivec2(ox, oy), 0).rgb * 255.0;
          float diff = abs(centerLuma - dot(neighbor, luma));
          if (diff > threshold) continue;
          float w = 1.0 - diff / threshold;
          total += neighbor * w;
          weight += w;
        }
      }
      float strength = clamp(amount / 100.0, 0.0, 1.0) * 0.78;
      // Match Uint8ClampedArray rounding and retain original alpha and borders.
      result = vec4(roundEven(mix(rgb, total / weight, strength)) / 255.0, center.a);
    }`;

  function createEngine() {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true, antialias: false, depth: false, stencil: false });
    if (!gl) throw new Error('Hardware WebGL2 unavailable');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
    if (!renderer || /swiftshader|llvmpipe|softpipe|software|lavapipe/i.test(renderer)) {
      throw new Error('Hardware renderer unavailable');
    }
    const program = gl.createProgram();
    const shaders = [];
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        shaders.push(shader);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('GPU filter unavailable');
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('GPU filter unavailable');
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      for (const shader of shaders) gl.deleteShader(shader);
    }
    gl.disable(gl.DITHER);
    canvas.addEventListener('webglcontextlost', () => { unavailable = true; });
    return { gl, program, renderer };
  }

  function apply(data, width, height, amount) {
    status = { used: false, reason: 'CPU fallback', renderer: engine?.renderer || '' };
    if (!amount || width < 3 || height < 3) return null;
    if (unavailable) return null;
    let gl, input, output, framebuffer;
    try {
      engine ||= createEngine();
      ({ gl } = engine);
      if (gl.isContextLost()) throw new Error('GPU context unavailable');
      const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      if (width > Math.min(limit, viewport[0]) || height > Math.min(limit, viewport[1]) || width * height > 64000000) {
        status.reason = 'Image exceeds GPU filter limits';
        return null;
      }
      input = gl.createTexture();
      output = gl.createTexture();
      framebuffer = gl.createFramebuffer();
      gl.activeTexture(gl.TEXTURE0);
      for (const [texture, pixels] of [[input, data], [output, null]]) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('GPU buffer unavailable');
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.useProgram(engine.program);
      gl.uniform1i(gl.getUniformLocation(engine.program, 'photo'), 0);
      gl.uniform1f(gl.getUniformLocation(engine.program, 'amount'), amount);
      gl.viewport(0, 0, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const pixels = new Uint8Array(data.length);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) throw new Error('GPU filter failed');
      status = { used: true, reason: 'GPU denoise completed', renderer: engine.renderer };
      return pixels;
    } catch {
      unavailable = true;
      return null;
    } finally {
      if (gl) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (framebuffer) gl.deleteFramebuffer(framebuffer);
        if (input) gl.deleteTexture(input);
        if (output) gl.deleteTexture(output);
      }
    }
  }
  window.itszGpuDenoise = { apply, getStatus: () => ({ ...status }) };
})();
