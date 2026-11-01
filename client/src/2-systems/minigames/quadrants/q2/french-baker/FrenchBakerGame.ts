/**
 * 2-systems/minigames/quadrants/q2/french-baker/FrenchBakerGame.ts
 * Game 17 — French Baker. Bake bread by catching falling ingredients.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const BAKER_COLOR = 0xffd700;
const INGREDIENT_COLOR = 0xff69b4;

export class FrenchBakerGame implements Minigame {
  readonly id = minigameId('q1_french_baker');

  private scene: THREE.Group | null = null;
  private baker: THREE.Mesh | null = null;
  private ingredients: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const bGeo = new THREE.BoxGeometry(0.6, 0.8, 0.6);
    const bMat = new THREE.MeshLambertMaterial({ color: BAKER_COLOR });
    this.baker = new THREE.Mesh(bGeo, bMat);
    this.baker.position.set(0, 0.4, 0);
    ctx.scene.add(this.baker);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);

    for (let i = 0; i < 12; i++) {
      const iGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const iMat = new THREE.MeshLambertMaterial({ color: INGREDIENT_COLOR });
      const ingredient = new THREE.Mesh(iGeo, iMat);
      ingredient.position.set((Math.random() - 0.5) * 14, 6 + i * 2, 0);
      ctx.scene.add(ingredient);
      ctx.registerTeardown(iGeo);
      ctx.registerTeardown(iMat);
      this.ingredients.push(ingredient);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.baker) return;

    this.baker.position.x += this.moveX * 5 * dt;
    this.baker.position.x = Math.min(Math.max(this.baker.position.x, -7), 7);

    const bakerBox = new THREE.Box3().setFromObject(this.baker);
    for (let i = this.ingredients.length - 1; i >= 0; i--) {
      const ing = this.ingredients[i];
      ing.position.y -= 3 * dt;
      if (ing.position.y < -2) {
        ing.position.y = 8;
        ing.position.x = (Math.random() - 0.5) * 14;
      }
      if (bakerBox.intersectsBox(new THREE.Box3().setFromObject(ing))) {
        this.scene?.remove(ing);
        this.ingredients.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.baker) { ctx.scene?.remove(this.baker); this.baker = null; }
    for (const ing of this.ingredients) {
      ctx.scene?.remove(ing);
    }
    this.ingredients = [];
  }
}