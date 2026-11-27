// @vitest-environment happy-dom
//
// Milestone 3 — outliner query engine (name:/type:/has:/tag:/layer:/is:/regex).

import { describe, expect, it } from 'vitest';
import { filterEntities, matchEntity, parseQuery, type OutlinerEntity } from '@engine/4-runtime/editor/outliner/OutlinerQuery';

const hero: OutlinerEntity = { id: 'e1', name: 'Hero', type: 'Mesh', tags: ['Enemy'], layer: 'Default', visible: true, locked: false, hasScript: true };
const box: OutlinerEntity = { id: 'e2', name: 'Box', type: 'Whitebox', tags: [], layer: 'Default', visible: false, locked: true, hasScript: false };

describe('OutlinerQuery', () => {
  it('parses field tokens and barewords', () => {
    const tokens = parseQuery('name:foo type:Mesh is:Visible /ab.*/');
    expect(tokens.map((t) => t.field)).toEqual(['name', 'type', 'is', 'regex']);
  });

  it('matches by name, type, tag, has and is', () => {
    expect(matchEntity(hero, parseQuery('type:Mesh'))).toBe(true);
    expect(matchEntity(hero, parseQuery('tag:Enemy'))).toBe(true);
    expect(matchEntity(hero, parseQuery('has:Script'))).toBe(true);
    expect(matchEntity(box, parseQuery('is:Visible'))).toBe(false);
    expect(matchEntity(box, parseQuery('is:Locked'))).toBe(true);
  });

  it('filters a list by a composite query', () => {
    const result = filterEntities([hero, box], 'type:Mesh is:Visible');
    expect(result.map((e) => e.id)).toEqual(['e1']);
  });

  it('supports regex name search', () => {
    expect(filterEntities([hero, box], '/^he/').map((e) => e.id)).toEqual(['e1']);
  });
});