import * as THREE from 'three';
import { generateBackdropAtlas } from '@engine/2-systems/render/2d/BackdropAtlasGenerator';
import type { BackdropVariant } from '@engine/2-systems/render/2d/BackdropAtlasGenerator';
import type { SpriteAtlas2D, TwoDRenderPass } from '@engine/2-systems/render/2d/TwoDTypes';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

export const BACKDROP_ATLAS_ID = 'backdrop_svg';

type AtlasLookup = {
	getAtlas(id: string): SpriteAtlas2D | null;
	registerAtlas(atlas: SpriteAtlas2D): void;
	noteUsage(atlasId: string, count: number): void;
};

export interface BackdropSpriteSystemOptions {
	/** In the hub/frontier profile the backdrop is drawn as a clip-space 3D quad instead; this 2D layer stays out entirely. */
	isHub?: () => boolean;
	/** Selects the authored variant to generate when no atlas is registered yet. */
	variant?: () => BackdropVariant;
}

interface ViewBounds {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

/** Cover-fit: the smallest size with the image's aspect that covers the whole view (no letterboxing). */
export function computeBackdropSpriteSize(bounds: ViewBounds, aspect: number): { width: number; height: number } {
	const viewWidth = bounds.right - bounds.left;
	const viewHeight = bounds.top - bounds.bottom;
	if (viewWidth / Math.max(viewHeight, 1e-6) < aspect) {
		return { width: viewHeight * aspect, height: viewHeight };
	}
	return { width: viewWidth, height: viewWidth / aspect };
}

export class BackdropSpriteSystem {
	private readonly scene = new THREE.Scene();
	private readonly isHub: () => boolean;
	private readonly variantSelector?: () => BackdropVariant;
	private mesh: THREE.Mesh | null = null;
	private systemContext: SystemContext | null = null;
	private lastRenderedLayerCount = -1;

	constructor(options: BackdropSpriteSystemOptions = {}) {
		this.isHub = options.isHub ?? (() => false);
		this.variantSelector = options.variant;
	}

	get enabled(): boolean {
		return !this.isHub();
	}

	init(ctx: SystemContext): void {
		this.systemContext = ctx;
		if (!this.enabled) return;
		const atlasSystem = this.systemContext?.systems.spriteAtlasSystem as AtlasLookup | undefined;
		if (!atlasSystem) return;
		if (!atlasSystem.getAtlas(BACKDROP_ATLAS_ID)) {
			atlasSystem.registerAtlas(generateBackdropAtlas({ variant: this.variantSelector?.() }));
		}
	}

	setSystemContext(ctx: SystemContext): void {
		this.init(ctx);
	}

	getCapabilities(): SystemCapabilities {
		return {
			usesEventBus: true,
			usesReplication: false,
			exposesDebug: true,
			hasDebugIntegration: true,
			deterministic: true,
			usesSystemContext: this.systemContext !== null,
			usesNetworkFacade: false,
		};
	}

	getDebugState(): Record<string, unknown> {
		return {
			status: 'ok',
			active: this.enabled,
			hub: this.isHub(),
			metrics: {
				layerCount: this.enabled ? 1 : 0,
			},
		};
	}

	private ensureMesh(atlas: SpriteAtlas2D): THREE.Mesh {
		if (!this.mesh) {
			const geometry = new THREE.PlaneGeometry(1, 1);
			const material = new THREE.MeshBasicMaterial({
				map: atlas.texture,
				transparent: true,
				depthTest: false,
				depthWrite: false,
			});
			this.mesh = new THREE.Mesh(geometry, material);
			this.mesh.name = 'backdrop_sprite';
			this.mesh.renderOrder = -2000;
			this.mesh.frustumCulled = false;
			this.scene.add(this.mesh);
		} else {
			(material => { (material as THREE.MeshBasicMaterial).map = atlas.texture; })(this.mesh.material as THREE.Material);
		}
		return this.mesh;
	}

	update(): void {
		if (!this.enabled) return;
		const atlasSystem = this.systemContext?.systems.spriteAtlasSystem as AtlasLookup | undefined;
		const camera2D = this.systemContext?.systems.camera2DSystem as { getBounds(): ViewBounds } | undefined;
		if (!atlasSystem || !camera2D) return;
		const atlas = atlasSystem.getAtlas(BACKDROP_ATLAS_ID);
		if (!atlas) return;
		const bounds = camera2D.getBounds();
		const mesh = this.ensureMesh(atlas);
		const frame = atlas.frames['backdrop'];
		const aspect = frame ? frame.width / frame.height : atlas.width / atlas.height;
		const size = computeBackdropSpriteSize(bounds, aspect);
		mesh.scale.set(size.width, size.height, 1);
		mesh.position.set((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2, -30);
		atlasSystem.noteUsage(BACKDROP_ATLAS_ID, 3);
		this.lastRenderedLayerCount = 1;
	}

	getRenderPasses(): TwoDRenderPass[] {
		if (!this.enabled) return [];
		const camera2D = this.systemContext?.systems.camera2DSystem as { getWorldCamera(): THREE.Camera } | undefined;
		if (!camera2D) return [];
		return [{ layer: 'background', scene: this.scene, camera: camera2D.getWorldCamera() }];
	}

	dispose(): void {
		if (this.mesh) {
			this.mesh.geometry?.dispose();
			(this.mesh.material as THREE.Material | undefined)?.dispose();
			this.mesh = null;
		}
		this.scene.clear();
		this.systemContext = null;
		this.lastRenderedLayerCount = -1;
	}
}
