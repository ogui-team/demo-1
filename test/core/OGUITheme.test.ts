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

import { OGUI, injectOGUIStylesheet } from '../../client/src/2-systems/render/ui/OGUITheme'

describe('OGUITheme', () => {
  it('exports expected design tokens', () => {
    expect(OGUI.bgBase).toBe('rgba(11, 11, 11, 0.93)')
    expect(OGUI.hpFull).toBe('#6aaa6c')
    expect(OGUI.zDialog).toBe(9500)
  })

  it('injects stylesheet only once', () => {
    injectOGUIStylesheet()
    injectOGUIStylesheet()
    expect(document.getElementById('ogui-stylesheet')).not.toBeNull()
    expect(document.querySelectorAll('#ogui-stylesheet').length).toBe(1)
  })
})

