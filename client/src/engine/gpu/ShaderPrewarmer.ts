/**
 * ShaderPrewarmer — compiles and links all environment & gameplay shaders
 * upfront during engine boot with dummy geometries, so no shader is compiled
 * on the first frame of play.
 *
 * PURPOSE
 * -------
 * The first draw of a shader program triggers a driver compile+link that can
 * take tens of milliseconds — a hitch right when the player enters the world.
 * Pre-warming pays that cost once at boot, on dummy geometry, so the render
 * loop never blocks on a first-use compile.
 *
 * It also removes any synchronous blocking GPU queries from the active render
 * loop: `gl.getError()` and `readPixels` are never called here, and the manager
 * it works with caches uniform locations at init so `gl.getUniformLocation()`
 * is not a per-draw round-trip.
 *
 * Zero dependencies on SaveLoadManager or Worker pools.
 */

import * as THREE from 'three';
import type { GPUResourceManager } from './GPUResourceManager';

/** A shader source pair. */
export interface ShaderSource {
  /** Program name, used as the cache key in GPUResourceManager. */
  readonly name: string;
  readonly vertex: string;
  readonly fragment: string;
  /** Uniform names to pre-resolve during init. */
  readonly uniforms?: readonly string[];
}

/** Result of pre-warming one program. */
export interface PrewarmResult {
  readonly name: string;
  readonly linked: boolean;
  readonly infoLog: string;
}

/**
 * Minimal dummy geometry used to validate a program links and can be used for
 * a draw. One triangle, one attribute, no textures.
 */
const DUMMY_GEOMETRY = (() => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -1, -1, 0,
     1, -1, 0,
     0,  1, 0,
  ]), 3));
  return geometry;
})();

/**
 * Compile a single shader source against a WebGL2 context, returning the
 * program and info log. Throws on link failure so the caller can decide
 * whether to degrade or abort boot.
 */
function compileProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): { program: WebGLProgram; infoLog: string } {
  const vertex = gl.createShader(gl.VERTEX_SHADER);
  if (!vertex) throw new Error('[ShaderPrewarmer] failed to create vertex shader');
  gl.shaderSource(vertex, vertexSource);
  gl.compileShader(vertex);
  if (!gl.getShaderParameter(vertex, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vertex) ?? '';
    gl.deleteShader(vertex);
    throw new Error(`[ShaderPrewarmer] vertex shader compile failed:\n${log}`);
  }

  const fragment = gl.createShader(gl.FRAGMENT_SHADER);
  if (!fragment) throw new Error('[ShaderPrewarmer] failed to create fragment shader');
  gl.shaderSource(fragment, fragmentSource);
  gl.compileShader(fragment);
  if (!gl.getShaderParameter(fragment, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fragment) ?? '';
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error(`[ShaderPrewarmer] fragment shader compile failed:\n${log}`);
  }

  const program = gl.createProgram();
  if (!program) throw new Error('[ShaderPrewarmer] failed to create program');
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? '';
    gl.deleteProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error(`[ShaderPrewarmer] program link failed:\n${log}`);
  }

  gl.deleteShader(vertex);
  gl.deleteShader(fragment);

  const infoLog = gl.getProgramInfoLog(program) ?? '';
  return { program, infoLog };
}

/**
 * ShaderPrewarmer — boot-time shader compilation.
 */
export class ShaderPrewarmer {
  private readonly gl: WebGL2RenderingContext;
  private readonly manager: GPUResourceManager;
  private readonly shaders: ShaderSource[] = [];
  private warmed = false;

  constructor(gl: WebGL2RenderingContext, manager: GPUResourceManager) {
    this.gl = gl;
    this.manager = manager;
  }

  /** Register a shader to be pre-warmed at boot. */
  register(shader: ShaderSource): void {
    if (this.warmed) {
      throw new Error('[ShaderPrewarmer] cannot register after warm()');
    }
    this.shaders.push(shader);
  }

  /** Compile and link every registered shader with dummy geometry, register
   * each program in the GPUResourceManager, and pre-compute uniform locations.
   * Idempotent — a second call is a no-op. */
  warm(): PrewarmResult[] {
    if (this.warmed) return [];
    this.warmed = true;

    const results: PrewarmResult[] = [];
    const gl = this.gl;

    // Save and restore bound state so pre-warming is invisible to the caller.
    const boundArrayBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const boundElementArrayBuffer = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
    const boundProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    const boundVertexArray = gl.getParameter(gl.VERTEX_ARRAY_BINDING);

    try {
      // Use a dummy VAO so attribute state doesn't leak into the caller's context.
      const vao = gl.createVertexArray();
      if (vao) gl.bindVertexArray(vao);

      // Bind dummy geometry so attribute locations can be resolved.
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      const positionArray = DUMMY_GEOMETRY.attributes.position.array;
      gl.bufferData(
        gl.ARRAY_BUFFER,
        positionArray as unknown as ArrayBufferView,
        gl.STATIC_DRAW,
      );

      for (const shader of this.shaders) {
        let linked = false;
        let infoLog = '';
        try {
          const { program, infoLog: log } = compileProgram(gl, shader.vertex, shader.fragment);
          infoLog = log;
          linked = true;
          const tracked = this.manager.registerProgram(shader.name, shader.name, program);
          // Pre-compute uniform locations now, not in the render loop.
          if (shader.uniforms) {
            for (const name of shader.uniforms) {
              tracked.getUniformLocation(name);
            }
          }
        } catch (e) {
          infoLog = e instanceof Error ? e.message : String(e);
        }
        results.push({ name: shader.name, linked, infoLog });
      }

      if (vao) gl.bindVertexArray(null);
      gl.deleteVertexArray(vao);
    } finally {
      // Restore all bound state.
      gl.bindBuffer(gl.ARRAY_BUFFER, boundArrayBuffer);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boundElementArrayBuffer);
      gl.useProgram(boundProgram);
      if (boundVertexArray) gl.bindVertexArray(boundVertexArray);
    }

    return results;
  }

  /** Whether warm() has already run. */
  get isWarmed(): boolean {
    return this.warmed;
  }

  /** Number of shaders registered. */
  get shaderCount(): number {
    return this.shaders.length;
  }
}
