---
title: "DOM-Overlay Architecture for Editor UI"
created: 2026-05-12
updated: 2026-10-03
status: "partially superseded — see WARNING below"
---

# DOM-Overlay Architecture Implementation

> **WARNING — this document was stale until 2026-10-03, and it caused a bug.**
>
> It described a three-layer world (`#canvas` → `#editor-ui-container` → `#ui`)
> and omitted the layer that actually carries the editor UI: `.editor-dock-layout`
> at **z-index 1200**, injected at runtime by `EditorDockLayout.ensureStyle()`.
> Every pointer-path claim below was written against a DOM that no longer exists.
>
> The specific damage: the "Pointer Events Strategy" section asserted
> *"Canvas (default pointer-events: auto)"*. That was true in play mode and false
> in editor mode, where the canvas is re-parented into the dock's center slot and
> **inherits** `pointer-events: none`. Believing the doc produced a confident,
> wrong diagnosis of a broken drag-and-drop path on 2026-10-02 — the reasoning
> chain was checked against this sentence rather than against the DOM.
>
> Also wrong, verified 2026-10-03: `EditorToolsUI` is never constructed (both
> code samples below that reference it are fiction), `#editor-ui-container` is
> initialized but **empty**, and `#ui` is hidden after boot. The browser snippets
> in "Testing" query `#editor-tools-toolbar`, an element that never exists.

## Overview

The editor UI now uses an **industry-standard DOM-Overlay pattern** for clean separation between the 3D WebGL canvas (render layer) and interactive HTML/CSS UI elements (UI layer). This pattern is used by Three.js, PlayCanvas, and Babylon.js and provides superior performance, compatibility, and maintainability compared to experimental browser APIs.

## Architecture Layers

### Layer 1: Canvas (z-index: 1) - 3D WebGL Viewport
- **Purpose**: Exclusive 3D rendering using THREE.js
- **Content**: Scene graph, entities, gizmos, visual debug rendering
- **Input**: Handles all 3D viewport interactions (camera controls, entity selection, gizmo dragging)
- **Styling**: `position: fixed; inset: 0` in play mode, `position: absolute; inset: 0` in editor mode. Both `z-index: 1`. Set in `RendererRebindService.bindSceneRootToViewport`, **not** in CSS — the stylesheet only sets `position/top/left/width/height`.
- **Key Detail**: Never contains HTML UI elements, and it is **re-parented** between play and editor mode (see "Where the canvas actually lives")

```html
<canvas id="canvas" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 1;"></canvas>
```

### Layer 2: Editor UI Container (z-index: 2) - **initialized but EMPTY**
- **Purpose**: Was intended to host all interactive editor controls and panels
- **Status**: `initializeEditorUIOverlay()` runs at boot (`bootstrapMinimalRuntime.ts:35`), but `mountElement()` is never called on any active path, so `#editor-ui-container` has no children. It is a no-op layer today — every visible panel is mounted into the dock instead.
- **Pointer Events**: 
  - Container has `pointer-events: none` (clicks pass through to canvas)
  - Children have `pointer-events: auto` (clicks captured by UI) — currently a rule with nothing to match

```html
<div id="editor-ui-container" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 2; pointer-events: none; overflow: hidden;">
</div>

<style>
  #editor-ui-container > * {
    pointer-events: auto;
  }
</style>
```

### Layer 3: Dock (z-index: 1200) - **the real editor UI layer**
- **Purpose**: Panel docking for the editor shell
- **Status**: This is what actually renders the editor UI. `TopActionBar` in the topbar slot, `Hierarchy` left, `Inspector` right, `Systems` bottom — all mounted in `createRuntimeUiCompositionCoordinator.ts` via `dockLayout.setPanel(...)` / `setTopbar(...)`.
- **Stylesheet**: injected at runtime by `EditorDockLayout.ensureStyle()` into `document.head`, not present in `index.html`
- **Pointer Events**: root and all layout wrappers are `none`; only `__panel` and `__handle` are `auto`. Full table and rationale in "Pointer Events Strategy".

This layer was missing from this document entirely until 2026-10-03. It is the highest-z-index persistent layer and the reason editor clicks behave the way they do.

### Layer 4: Bootloader Messages (z-index: 1000) - Status & Loading UI
- **Purpose**: High-priority loading messages and status displays during bootstrap
- **Content**: "Initializing...", error messages, status updates
- **Behavior**: Hidden after boot — `bootloader.ts:565` sets `display: none`. Note this is **below** the dock (1200) but above `#canvas` (1) and `#editor-ui-container` (2).
- **Styling**: `position: absolute; top: 0; left: 0; width: 100%;`

```html
<div id="ui" style="position: absolute; top: 0; left: 0; width: 100%; height: 100vh; z-index: 1000; pointer-events: none;"></div>
```

### Full z-index census

Higher z-index wins. Collected 2026-10-03.

| Layer | z-index | pointer-events | Active |
|---|---|---|---|
| `#canvas` | 1 | `auto` (explicit) | yes |
| `#editor-ui-container` | 2 | `none` (empty) | initialized, unused |
| `#ui` | 1000 | `none` | no — hidden after boot |
| Bootloader UI | 9999 | inline | only during boot |
| `.editor-dock-layout` | **1200** | `none` root, `auto` panels | **yes — the editor** |
| Editor speed OSD | 1300 | `none` | when in editor mode |
| `#engine-hotkey-hint` | 8990 | `none` | yes |
| `#cs-main-menu` | 9000 | inline | yes |
| `#flythrough-overlay` | 1000 | `none` | F9 only |

## Why DOM-Overlay Instead of HTML-in-Canvas?

### HTML-in-Canvas API (Rejected)
- **Status**: Experimental WICG proposal, hidden behind `chrome://flags/#canvas-draw-element`
- **Issues**:
  - Only works on Chromium (Chrome/Edge)
  - Breaks on Safari, Firefox, standard Chrome without flags
  - Unsafe for Render.com production deployments
  - Requires users to enable experimental browser features
  - No standardization timeline or guarantee of future support

### DOM-Overlay Pattern (Chosen)
- **Status**: Industry standard, proven in production
- **Advantages**:
  - Works on all modern browsers (Chrome, Firefox, Safari, Edge)
  - No browser flags or experimental features required
  - Proven pattern used by Three.js, PlayCanvas, Babylon.js
  - Standard HTML/CSS/DOM APIs only
  - Better performance (no canvas drawing overhead for UI)
  - Easier to style and maintain
  - Better accessibility (semantic HTML)

## System Components

### 1. EditorUIOverlay (Core Container Manager)
**File**: [client/src/4-runtime/editor/ui/EditorUIOverlay.ts](client/src/4-runtime/editor/ui/EditorUIOverlay.ts)

Manages the `#editor-ui-container` DOM element and provides utilities for mounting UI elements.

```typescript
import { initializeEditorUIOverlay, getEditorUIOverlay } from './EditorUIOverlay';

// In bootstrap:
const overlay = initializeEditorUIOverlay();

// Mount UI element:
const button = document.createElement('button');
button.textContent = 'My Button';
overlay.mountElement(button, 'my-button-id');

// Create styled panel:
const panel = overlay.createPanel({
  id: 'my-panel',
  style: {
    position: 'absolute',
    top: '10px',
    left: '10px',
    background: 'rgba(0, 0, 0, 0.8)',
  }
});
overlay.mountElement(panel);
```

**Key Methods**:
- `initialize()` - Set up container and styles
- `getContainer()` - Get the #editor-ui-container div
- `mountElement(element, id?)` - Add UI element to overlay
- `unmountElement(element)` - Remove UI element
- `clear()` - Clear all UI elements
- `show()` / `hide()` - Toggle overlay visibility
- `setPointerEventsEnabled(bool)` - Control pointer event passthrough
- `createPanel(options)` - Create styled container
- `createButton(options)` - Create styled button

### 2. EditorToolsUI — **DEAD, do not follow this section**
**File**: [client/src/4-runtime/editor/ui/EditorToolsUI.ts](client/src/4-runtime/editor/ui/EditorToolsUI.ts)

⚠️ **The code samples below are fiction.** `EditorToolsUI` is never constructed.
`getEditorToolsUI` and `initializeEditorToolsUI` have no callers, and
`createRuntimeUiCompositionCoordinator.ts` — cited here as mounting it — contains
no import and no instantiation of it across all 1870 lines.

The toolbar it described was replaced by `TopActionBar` in the dock's topbar slot
(`createRuntimeUiCompositionCoordinator.ts:693` and `:1588`). It also sets
`#editor-tools-toolbar`, an element that never appears in a live DOM, so the
browser checks in "Testing the Implementation" that query it cannot run.

The original (stale) description:

```typescript
// NOT PRESENT ANYWHERE — kept only so the drift is traceable.
import { initializeEditorToolsUI } from './EditorToolsUI';

const toolsUI = initializeEditorToolsUI();
```

Delete this section together with `EditorToolsUI.ts` when that is scheduled. It
has three dead locals of its own (`terrainBtn`, `wallDraftBtn`, `splineDraftBtn`
are created and never appended).

### 3. Bootstrap Integration
**File**: [client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts](client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts)

The DOM-Overlay is initialized during runtime UI composition:

1. Minimal runtime bootstrap initializes the canvas (`bootstrapMinimalRuntime.ts:26-31`)
2. `initializeEditorUIOverlay()` runs (`:35`) — but mounts nothing, see Layer 2
3. `EditorDockLayout` injects its stylesheet and mounts as the real editor layer (`createRuntimeUiCompositionCoordinator.ts:78`)
4. Panels mount into dock slots: `setPanel('left'|'right'|'bottom', …)` and `setTopbar(…)` (`:1585-1588`)

```typescript
// Real, verified wiring — createRuntimeUiCompositionCoordinator.ts
const dockLayout = new EditorDockLayout();            // :78
const topActionBar = new TopActionBar({ /* … */ });  // :693

dockLayout.setPanel('left', 'Hierarchy', hierarchyPanel.getElement());     // :1585
dockLayout.setPanel('right', 'Inspector', inspectorPanel.getElement());    // :1586
dockLayout.setPanel('bottom', 'Systems', tabbedBottomPanel.getElement());  // :1587
dockLayout.setTopbar(topActionBar.getElement());                           // :1588
```

Stylesheets are injected at runtime, not shipped in `index.html`:
- `EditorDockLayout.ensureStyle()` → `<style id="editor-dock-layout-style">`
- `ThemeManager.ensureVariables()` → `<style id="engine-suite-theme-vars">` (the `--suite-*` variables)
- `OGUITheme.injectOGUIStylesheet()` → `<style id="ogui-stylesheet">`

## Pointer Events Strategy

### The rule that decides everything

`pointer-events` is an **inherited** CSS property, and — this is the part that
is easy to get wrong — **a descendant can re-enable it**. A parent with
`pointer-events: none` does *not* make its children untouchable; a child that
declares `auto` is a fully hit-testable element. That is what makes the overlay
pattern work at all, and it is the reason the drag-and-drop failure below is
invisible to left-click testing.

The corollary is the trap: an element that inherits `none` and never declares its
own value is **not a hit target**, and no amount of left-click testing will
reveal it.

### Layer 0 (undocumented until 2026-10-03): the dock

`.editor-dock-layout` is `position: fixed; inset: 0; z-index: 1200`, injected by
`EditorDockLayout.ensureStyle()` into `document.head` at runtime. It sits **above**
`#canvas`, `#editor-ui-container` and `#ui`, and it is almost entirely
transparent to pointer input:

| Element | pointer-events | Where |
|---|---|---|
| `.editor-dock-layout` | `none` (root) | `EditorDockLayout.ts:23` |
| `.editor-dock-layout--is-dragging` | `auto` (during dock resize only) | `EditorDockLayout.ts:30` |
| `__viewport` | `none` | `EditorDockLayout.ts:40` |
| `__grid` | `none` | `EditorDockLayout.ts:46` |
| `__slot` (all four, incl. `--center`) | `none` | `EditorDockLayout.ts:57`, `:114` |
| `__panel` | **`auto`** | `EditorDockLayout.ts:74` |
| `__handle` | **`auto`** | `EditorDockLayout.ts:134` |

`--center` is deliberately transparent and carries the reason in a comment
(`EditorDockLayout.ts:107-115`): with `auto` it swallowed every left click over
the viewport, because it stacks above the viewport layer that owns the canvas.

### Where the canvas actually lives

The canvas is **re-parented**, not fixed:

- **Play** → appended to `document.body`, `position: fixed; inset: 0; z-index: 1`
- **Editor** → `host.replaceChildren(canvas)` into `#editor-center-viewport`,
  which *is* `slotMap.center`, `position: absolute; inset: 0; z-index: 1`

Both in `RendererRebindService.bindSceneRootToViewport`. In editor mode the
canvas therefore inherits `pointer-events: none` from the center slot. As of
2026-10-03 `RendererRebindService.ts:70` declares `canvas.style.pointerEvents =
'auto'` before the re-parent, which is what re-admits it to the hit test
without making the slot interactive again.

**Verify with the DOM, not with this document:**

```javascript
// The canvas is only a hit target if it declares its own value.
getComputedStyle(document.getElementById('canvas')).pointerEvents   // expect "auto", NOT "none"

// What the browser actually resolves a point to. This is the ground truth.
document.elementFromPoint(innerWidth / 2, innerHeight / 2)
```

### Default behavior (corrected)

```
User left click
    ↓
window-level listeners — InputManager binds here and NEVER reads event.target,
so left click works regardless of hit-testing
    ↓
editor chain routes by target: InputRouter.isViewportSurfaceTarget / isUiTarget
```

That last line is the asymmetry that hid the drag bug for so long: the pointer
path tolerates a canvas that is not a hit target, the HTML5 drag path does not.

### HTML5 drag-and-drop — different rules entirely

The browser runs its **own** hit test for `dragover` / `drop` and dispatches to
whatever it finds. Consequences that bit us:

1. **An element that is not a hit target can never receive `drop`.**
2. **Window-level listeners still see the event.** A `window` capture listener
   receives any event that propagates to `window`, whatever the target. So the
   "forbidden cursor" symptom is *not* reliable evidence that no handler ran —
   if a `dragover` was already `preventDefault()`ed somewhere, the drop does fire
   and simply arrives at an element nobody owns.
3. **A listener on a `pointer-events: none` element only ever fires via
   bubbling** from a hit-tested descendant. It is not itself reachable.

The prefab drop therefore uses a **window-level capture** net
(`createRuntimeUiCompositionCoordinator.ts`), which no amount of layering,
z-index or `pointer-events` can defeat, guarded so a drop the canvas already
handled is not committed twice.

### Interactive element behavior
```
User Click on UI Element
    ↓
.editor-dock-layout__panel (pointer-events: auto) → captured
    ↓
Event listener on panel → handles click
    ↓
Canvas doesn't receive event
```

### Implementation Details

**HTML Structure**:
```html
<div id="editor-ui-container" style="pointer-events: none;">
  <button style="pointer-events: auto;">Click me</button>
  <div style="pointer-events: auto;">Panel</div>
</div>
```

**CSS Rule** (in `client/src/index.html:44-46`):
```css
#editor-ui-container > * {
  pointer-events: auto;
}
```

This allows:
1. Nested elements inside UI panels to inherit parent's pointer-events
2. Empty space in container to pass clicks through to canvas
3. Fine-grained control via element-level styles

### Do not set an inline `pointer-events` on the dock root

`UICompositionCoordinator` used to write `root.style.pointerEvents = 'auto'` when
the editor opened, and to clear it to `'none'` on prefab-drag start. The inline
`auto` **beats** the stylesheet's `none`, so the first prefab drag promoted the
full-viewport dock root to a hit target covering the entire window at z-index
1200 — every later viewport click resolved to the dock root instead of the
canvas. `releaseDockRootPointerEvents()` now removes the inline property instead
of setting a value, so the stylesheet stays authoritative.

## Adding New UI Elements to Overlay

### Simple Button
```typescript
import { getEditorUIOverlay } from './EditorUIOverlay';

const overlay = getEditorUIOverlay();

const button = overlay.createButton({
  label: 'My Action',
  onClick: () => {
    console.log('Button clicked!');
  },
  style: {
    position: 'absolute',
    top: '50px',
    right: '10px',
  }
});

overlay.mountElement(button);
```

### Custom Panel
```typescript
const panel = overlay.createPanel({
  id: 'my-custom-panel',
  style: {
    position: 'absolute',
    bottom: '10px',
    right: '10px',
    width: '300px',
    height: '200px',
    backgroundColor: 'rgba(20, 20, 30, 0.9)',
    border: '1px solid rgba(0, 217, 255, 0.3)',
    padding: '10px',
  }
});

// Add content
const title = document.createElement('h3');
title.textContent = 'My Panel';
title.style.cssText = 'color: #00d9ff; margin: 0 0 10px 0;';
panel.appendChild(title);

// Mount to overlay
overlay.mountElement(panel);
```

### Complex Component
```typescript
class MyCustomUI {
  private element: HTMLDivElement;
  private overlay: EditorUIOverlay;

  constructor() {
    this.overlay = getEditorUIOverlay();
    this.element = this.createUI();
  }

  private createUI(): HTMLDivElement {
    const container = this.overlay.createPanel({
      id: 'my-custom-ui',
      style: { /* styles */ }
    });

    // Build UI tree
    const button = this.overlay.createButton({
      label: 'Action',
      onClick: () => this.handleAction()
    });
    container.appendChild(button);

    return container;
  }

  mount(): void {
    this.overlay.mountElement(this.element);
  }

  unmount(): void {
    this.overlay.unmountElement(this.element);
  }

  private handleAction(): void {
    // Handle action
  }

  destroy(): void {
    this.unmount();
  }
}
```

## Styling & Theme Integration

### CSS Variables
All overlay UI elements should use the existing CSS variables for consistency:

```typescript
// Light theme colors
--suite-bg-0: background darkest
--suite-bg-1: background normal
--suite-bg-2: background lighter
--suite-fg-0: foreground brightest
--suite-fg-1: foreground normal
--suite-border: border color

// Accent colors
--suite-accent-0: primary accent (cyan)
--suite-accent-1: secondary accent
```

### Neon Cyan Aesthetic
```css
/* Toolbar buttons */
background-color: rgba(0, 217, 255, 0.1);
border: 1px solid rgba(0, 217, 255, 0.4);
color: #00d9ff;

/* Hover state */
background-color: rgba(0, 217, 255, 0.2);
border-color: rgba(0, 217, 255, 0.7);
box-shadow: 0 0 10px rgba(0, 217, 255, 0.3);
```

## Performance Considerations

### Why DOM-Overlay is Fast
1. **Separate Rendering Pipeline**: Canvas renders 3D, DOM renders 2D independently
2. **No Redraw Overhead**: Moving a UI button doesn't trigger canvas redraw
3. **Efficient Styling**: CSS handles all UI styling without JavaScript
4. **Selective Pointer Events**: Only interactive elements receive pointer events
5. **Standard Browser Optimization**: Browsers highly optimize DOM rendering

### Best Practices
- Keep UI panels in fixed positions when possible
- Use CSS animations instead of JavaScript animations
- Batch DOM changes
- Use absolute positioning for overlays (no layout recalculation needed)
- Keep styles on elements to avoid frequent style recalculation

## Browser Compatibility

✅ **Fully Supported**
- Chrome/Chromium 90+
- Firefox 88+
- Safari 14+
- Edge 90+
- All modern mobile browsers

❌ **No Support Needed For**
- Old IE versions (not supported by project)
- Legacy browsers (project targets modern web)

## Testing the Implementation

### Manual Testing
1. Open editor in browser (no flags needed)
2. Verify the dock appears (left Hierarchy, right Inspector, bottom Systems, top TopActionBar)
3. Click tool buttons → verify tool changes
4. Click empty canvas → verify viewport responds
5. Drag gizmo → verify entity transforms
6. Hover buttons → verify visual feedback

### Pointer Events Testing
```javascript
// In browser console:

// Test 1: is the canvas actually a hit target?
// This is the check that matters. Left click works even when this is "none",
// because InputManager listens on window and never reads event.target.
getComputedStyle(document.getElementById('canvas')).pointerEvents
// Expect "auto". If this says "none", HTML5 drag-and-drop onto the viewport
// will silently do nothing.

// Test 2: ground truth — what does the browser resolve a point to?
document.elementFromPoint(innerWidth / 2, innerHeight / 2)
// In the editor this must be the canvas, NOT a dock slot or the dock root.

// Test 3: the dock root must not carry an inline pointer-events
document.querySelector('.editor-dock-layout').style.pointerEvents
// Expect "" (empty = stylesheet decides). An "auto" here means a full-viewport
// hit target is sitting on top of the canvas.

// Test 4: the empty overlay layer
getComputedStyle(document.getElementById('editor-ui-container')).pointerEvents
// "none" — and it has no children, see Layer 2.
```

### Cross-Browser Testing
- Test on Chrome, Firefox, Safari
- Test on macOS, Windows, Linux
- Test on mobile browsers (iPad, Android)
- Verify no console errors in any browser

## Migration Guide: From Previous Implementations

### If You Had HTML-in-Canvas Code
```typescript
// OLD (reject this):
canvas.drawHTML(myHTMLElement);

// NEW:
const overlay = getEditorUIOverlay();
overlay.mountElement(myHTMLElement);
```

### If You Had Canvas Drawing for UI
```typescript
// OLD (reject this):
ctx.fillRect(...);
ctx.drawText(...);

// NEW:
const button = document.createElement('button');
button.textContent = 'My Button';
overlay.mountElement(button);
```

### If You Had Inline Styles
```typescript
// OLD:
element.style.pointerEvents = 'auto';

// NEW - Still works, but use EditorUIOverlay utilities:
const button = overlay.createButton({
  label: 'My Button',
  onClick: () => { /* ... */ }
});
overlay.mountElement(button);
```

## Troubleshooting

### UI Elements Not Appearing
1. Check `#editor-ui-container` exists in DOM
2. Verify z-index: 2 is set
3. Check element has `pointer-events: auto`
4. Verify parent chain doesn't have `display: none`

### Clicks Not Reaching Canvas
1. Check element has `pointer-events: none` (if you want passthrough)
2. Check UI element has `pointer-events: auto` (if you want to capture)
3. Verify z-index is correct (container at 2, canvas at 1)

### Styling Issues
1. Use CSS variables from theme (e.g., `var(--suite-bg-1)`)
2. Check z-index doesn't exceed 1000 (bootloader layer)
3. Use `position: absolute` for fixed UI elements
4. Test in multiple browsers for compatibility

### Performance Issues
1. Avoid frequent DOM modifications
2. Use CSS animations instead of JavaScript
3. Batch updates together
4. Check for memory leaks (remove event listeners)
5. Profile with DevTools Rendering tab

## Future Enhancements

### Planned
- Multi-select drag for prefabs
- Paint-drag directly in the viewport
- Minimizable UI sections
- Custom theme system

### Possible
- Window management for multi-document editing
- Tab groups for organization
- Context menus for UI elements

### Already implemented (was listed here as future)
- ~~Drag-and-drop support for UI panels~~ — implemented; see the window-level drop net in "HTML5 drag-and-drop"
- ~~Resizable panels~~ — `__handle` elements, `EditorDockLayout.ts:132-135`
- ~~Docking regions (top, left, right, bottom)~~ — implemented; `__slot--topbar/left/center/right/bottom`. The center slot deliberately stays pointer-transparent, see Layer 3.

## References

- [Three.js Documentation](https://threejs.org/docs/)
- [PlayCanvas Editor](https://developer.playcanvas.com/)
- [Babylon.js GUI](https://www.babylonjs-playground.com/)
- [MDN: Pointer Events](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent)
- [MDN: CSS position: absolute](https://developer.mozilla.org/en-US/docs/Web/CSS/position)
