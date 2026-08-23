/**
 * CrunchyModernPipeline - ULTRA MINIMAL
 * 
 * Dead simple implementation. Creates fresh meshes every frame.
 * No caching, no complexity. Just pure rendering.
 */

import * as THREE from 'three';

let gDebugLevel = 2;

// Global marker that pipeline loaded
(window as any).__crunchyModernLoaded = true;
console.log('[CrunchyModern] Module loaded');

export class CrunchyModernPipeline {
  private renderer: THREE.WebGLRenderer;
  private baseSceneRenderTarget: THREE.WebGLRenderTarget | null = null;
  private frameCount = 0;

  private readonly planeGeometry: THREE.PlaneGeometry;
  private readonly planeCamera: THREE.OrthographicCamera;
  private readonly planeScene: THREE.Scene;
  private readonly planeMesh: THREE.Mesh;
  private readonly materialLevel1: THREE.MeshBasicMaterial;
  private readonly materialLevel2: THREE.ShaderMaterial;
  private readonly materialLevel3: THREE.ShaderMaterial;
  private readonly materialLevel4: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.renderer = renderer;
    console.log('[CrunchyModern] Constructor called');

    this.planeGeometry = new THREE.PlaneGeometry(2, 2);
    this.planeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    this.planeCamera.position.z = 0;
    this.planeScene = new THREE.Scene();

    this.materialLevel1 = new THREE.MeshBasicMaterial({ map: null });
    this.materialLevel2 = new THREE.ShaderMaterial({
      uniforms: {
        uTexture: { value: null },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D uTexture; varying vec2 vUv; void main() { gl_FragColor = texture2D(uTexture, vUv); }`,
      depthWrite: false,
      depthTest: false,
      transparent: false,
    });

    this.materialLevel3 = new THREE.ShaderMaterial({
      uniforms: {
        uTexture: { value: null },
        uPixelSize: { value: 4.0 },
        uResolution: { value: new THREE.Vector2(width, height) },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform sampler2D uTexture;
        uniform float uPixelSize;
        uniform vec2 uResolution;
        varying vec2 vUv;

        void main() {
          vec2 pixelCoord = floor(vUv * uResolution / uPixelSize) * uPixelSize / uResolution;
          gl_FragColor = texture2D(uTexture, pixelCoord);
        }
      `,
      depthWrite: false,
      depthTest: false,
      transparent: false,
    });

    this.materialLevel4 = new THREE.ShaderMaterial({
      uniforms: {
        uTexture: { value: null },
        uPixelSize: { value: 3.0 },
        uResolution: { value: new THREE.Vector2(width, height) },
        uColorBits: { value: 5.0 },
        uDitherStrength: { value: 0.1 },
        uTime: { value: performance.now() / 1000.0 },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform sampler2D uTexture;
        uniform float uPixelSize;
        uniform vec2 uResolution;
        uniform float uColorBits;
        uniform float uDitherStrength;
        uniform float uTime;
        varying vec2 vUv;

        float rand(vec2 co) {
          return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
        }

        void main() {
          vec2 pixelCoord = floor(vUv * uResolution / uPixelSize) * uPixelSize / uResolution;
          vec4 color = texture2D(uTexture, pixelCoord);
          float levels = pow(2.0, uColorBits);
          color.rgb = floor(color.rgb * levels) / levels;
          float dither = rand(pixelCoord + vec2(uTime)) * uDitherStrength;
          color.rgb += dither;
          gl_FragColor = color;
        }
      `,
      depthWrite: false,
      depthTest: false,
      transparent: false,
    });

    this.planeMesh = new THREE.Mesh(this.planeGeometry, this.materialLevel1);
    this.planeMesh.frustumCulled = false;
    this.planeScene.add(this.planeMesh);

    // Expose debug interface
    (window as any).__debugGraphicsConfig = {
      setDebugLevel: (level: number) => {
        gDebugLevel = level;
        console.log(`[CrunchyModern] Debug level: ${level}`);
      },
      getInfo: () => ({
        frameCount: this.frameCount,
        debugLevel: gDebugLevel,
        hasTarget: !!this.baseSceneRenderTarget,
      }),
    };
  }

  setBaseSceneRenderTarget(target: THREE.WebGLRenderTarget): void {
    this.baseSceneRenderTarget = target;
    console.log('[CrunchyModern] Target set');
  }

  update(): void {
    this.frameCount++;

    if (!this.baseSceneRenderTarget) {
      console.warn('[CrunchyModern] No target');
      return;
    }

    if (this.frameCount % 30 === 0) {
      console.log(`[CrunchyModern] Frame ${this.frameCount}, Level ${gDebugLevel}, Target:`, {
        width: this.baseSceneRenderTarget.width,
        height: this.baseSceneRenderTarget.height,
        texture: !!this.baseSceneRenderTarget.texture,
      });
    }

    try {
      switch (gDebugLevel) {
        case 0:
          break;
        case 1:
          this.level1_RawFBO();
          break;
        case 2:
          this.level2_Passthrough();
          break;
        case 3:
          this.level3_Pixelation();
          break;
        case 4:
          this.level4_CrunchyModern();
          break;
      }
    } catch (error) {
      console.error('[CrunchyModern] ERROR in render switch:', error);
    }
  }

  private level1_RawFBO(): void {
    const tex = this.baseSceneRenderTarget!.texture;
    this.materialLevel1.map = tex;
    this.materialLevel1.needsUpdate = true;
    this.planeMesh.material = this.materialLevel1;
    this.renderQuad();
  }

  private level2_Passthrough(): void {
    const tex = this.baseSceneRenderTarget!.texture;
    this.materialLevel2.uniforms.uTexture.value = tex;
    this.materialLevel2.needsUpdate = true;
    this.planeMesh.material = this.materialLevel2;
    this.renderQuad();
  }

  private level3_Pixelation(): void {
    const tex = this.baseSceneRenderTarget!.texture;
    const size = new THREE.Vector2();
    this.renderer.getSize(size);
    this.materialLevel3.uniforms.uTexture.value = tex;
    this.materialLevel3.uniforms.uResolution.value.copy(size);
    this.materialLevel3.needsUpdate = true;
    this.planeMesh.material = this.materialLevel3;
    this.renderQuad();
  }

  private level4_CrunchyModern(): void {
    const tex = this.baseSceneRenderTarget!.texture;
    const size = new THREE.Vector2();
    this.renderer.getSize(size);
    const settings = (window as any).__graphicsSettings || {
      pixelSize: 3.0,
      colorBits: 5.0,
      ditherEnabled: true,
    };

    this.materialLevel4.uniforms.uTexture.value = tex;
    this.materialLevel4.uniforms.uResolution.value.copy(size);
    this.materialLevel4.uniforms.uPixelSize.value = settings.pixelSize ?? 3.0;
    this.materialLevel4.uniforms.uColorBits.value = settings.colorBits ?? 5.0;
    this.materialLevel4.uniforms.uDitherStrength.value = settings.ditherEnabled ? 0.1 : 0.0;
    this.materialLevel4.uniforms.uTime.value = performance.now() / 1000.0;
    this.materialLevel4.needsUpdate = true;
    this.planeMesh.material = this.materialLevel4;
    this.renderQuad();
  }

  private renderQuad(): void {
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.planeScene, this.planeCamera);
  }

  dispose(): void {
    this.planeGeometry.dispose();
    this.materialLevel1.dispose();
    this.materialLevel2.dispose();
    this.materialLevel3.dispose();
    this.materialLevel4.dispose();
    console.log('[CrunchyModern] Disposed');
  }
}

