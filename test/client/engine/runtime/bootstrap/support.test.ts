// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it, beforeEach } from 'vitest'
import { readNumber, getDefaultServerHttpUrl, getDefaultServerWsUrl, getHalfExtentsFromRenderData } from '../../../../../client/src/4-runtime/runtime/bootstrap/support'

describe('bootstrap support utilities', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'location', {
      value: {
        protocol: 'https:',
        hostname: 'example.com',
        port: '8080',
      },
      writable: true,
    })
  })

  it('reads numbers with fallback', () => {
    expect(readNumber(3, 1)).toBe(3)
    expect(readNumber('foo', 5)).toBe(5)
    expect(readNumber(NaN, 2)).toBe(2)
  })

  it('builds default HTTP and WS URLs', () => {
    expect(getDefaultServerHttpUrl()).toBe('https://example.com:8080')
    expect(getDefaultServerWsUrl()).toBe('wss://example.com:8080')
  })

  it('keeps same-origin defaults for hosted non-local ports', () => {
    Object.defineProperty(window, 'location', {
      value: {
        protocol: 'https:',
        hostname: 'play.myengine.dev',
        port: '',
      },
      writable: true,
    })

    expect(getDefaultServerHttpUrl()).toBe('https://play.myengine.dev')
    expect(getDefaultServerWsUrl()).toBe('wss://play.myengine.dev')
  })

  it('computes half extents for all supported mesh types', () => {
    expect(getHalfExtentsFromRenderData({ meshType: 'sphere', geometry: { radius: 2 } })).toEqual({ x: 2, y: 2, z: 2 })
    expect(getHalfExtentsFromRenderData({ meshType: 'capsule', geometry: { radius: 1, height: 4 } })).toEqual({ x: 1, y: 3, z: 1 })
    expect(getHalfExtentsFromRenderData({ meshType: 'cylinder', geometry: { radiusTop: 0.5, radiusBottom: 1, height: 2 } })).toEqual({ x: 1, y: 1, z: 1 })
    expect(getHalfExtentsFromRenderData({ meshType: 'plane', geometry: { width: 4, height: 2 } })).toEqual({ x: 2, y: 0.1, z: 1 })
    expect(getHalfExtentsFromRenderData({ meshType: 'box', geometry: { width: 2, height: 4, depth: 6 } })).toEqual({ x: 1, y: 2, z: 3 })
  })
})
