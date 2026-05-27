---
title: "DOM-Overlay Architecture for Editor UI"
created: 2026-05-12
updated: 2026-05-12
status: "implemented"
---

# DOM-Overlay Architecture Implementation

## Overview

The editor UI now uses an **industry-standard DOM-Overlay pattern** for clean separation between the 3D WebGL canvas (render layer) and interactive HTML/CSS UI elements (UI layer). This pattern is used by Three.js, PlayCanvas, and Babylon.js and provides superior performance, compatibility, and maintainability compared to experimental browser APIs.

## Architecture Layers

### Layer 1: Canvas (z-index: 1) - 3D WebGL Viewport
- **Purpose**: Exclusive 3D rendering using THREE.js
- **Content**: Scene graph, entities, gizmos, visual debug rendering
- **Input**: Handles all 3D viewport interactions (camera controls, entity selection, gizmo dragging)
- **Styling**: `position: absolute; top: 0; left: 0; width: 100%; height: 100%;`
- **Key Detail**: Never contains HTML UI elements

```html
<canvas id="canvas" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 1;"></canvas>
```

### Layer 2: Editor UI Container (z-index: 2) - Interactive HTML/CSS UI
- **Purpose**: Host all interactive editor controls and panels
- **Content**: Tool buttons, inspector panels, hierarchy views, selectors
- **Pointer Events**: 
  - Container has `pointer-events: none` (clicks pass through to canvas)
  - Children have `pointer-events: auto` (clicks captured by UI)
- **Styling**: `position: absolute; top: 0; left: 0; width: 100%; height: 100%;`
- **Interaction Model**: 
  - Click on UI element → handled by UI element
  - Click on empty space → passes through to canvas for viewport interactions

```html
<div id="editor-ui-container" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 2; pointer-events: none; overflow: hidden;">
  <!-- All interactive UI elements mount here -->
</div>

<style>
  #editor-ui-container > * {
    pointer-events: auto;
  }
</style>
```

### Layer 3: Bootloader Messages (z-index: 1000) - Status & Loading UI
- **Purpose**: High-priority loading messages and status displays during bootstrap
- **Content**: "Initializing...", error messages, status updates
- **Behavior**: Appears above all other UI during engine startup, typically fades out once ready
- **Styling**: `position: absolute; top: 0; left: 0; width: 100%;`

```html
<div id="ui" style="position: absolute; top: 0; left: 0; width: 100%; height: 100vh; z-index: 1000; pointer-events: none;"></div>
```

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

### 2. EditorToolsUI (Toolbar & Tool Buttons)
**File**: [client/src/4-runtime/editor/ui/EditorToolsUI.ts](client/src/4-runtime/editor/ui/EditorToolsUI.ts)

Renders the editor tool buttons and coordinates tool selection events.

```typescript
import { initializeEditorToolsUI } from './EditorToolsUI';

// In UI coordinator:
const toolsUI = initializeEditorToolsUI();

// UI automatically renders:
// - SELECT, PAINT, WHITEBOX, DRAW WALLS tool buttons
// - UNDO, REDO, SAVE action buttons
// - All with neon cyan styling
```

**Features**:
- Auto-rendering toolbar at top-left of screen
- Neon cyan styling (cyberpunk aesthetic)
- Hover effects and visual feedback
- Event emission to coordinator for tool changes
- Status message display capability

### 3. Bootstrap Integration
**File**: [client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts](client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts)

The DOM-Overlay is initialized during runtime UI composition:

1. Minimal runtime bootstrap initializes canvas
2. EditorUIOverlay initialized with canvas ready
3. EditorToolsUI created and mounted to overlay
4. Other UI panels (Inspector, Hierarchy, etc.) can mount to overlay

```typescript
// In bootstrapMinimalRuntime.ts:
import { initializeEditorUIOverlay } from './EditorUIOverlay';

Engine.init(canvas, config);
initializeEditorUIOverlay();

// In createRuntimeUiCompositionCoordinator.ts:
import { EditorToolsUI } from './EditorToolsUI';

const editorToolsUI = new EditorToolsUI();
editorToolsUI.initialize();

// Listen for custom events:
window.addEventListener('editor:undo-requested', () => {
  applyEditorUndo();
});
window.addEventListener('editor:redo-requested', () => {
  applyEditorRedo();
});
window.addEventListener('editor:save-requested', () => {
  void saveCurrentMap();
});
```

## Pointer Events Strategy

### Default Behavior
```
User Click
    ↓
#editor-ui-container (pointer-events: none) → passes through
    ↓
Canvas (default pointer-events: auto)
    ↓
3D viewport interaction (camera, gizmo, selection)
```

### Interactive Element Behavior
```
User Click on UI Element
    ↓
#editor-ui-container > button (pointer-events: auto) → captured
    ↓
Event listener on button → handles click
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

**CSS Rule**:
```css
#editor-ui-container > * {
  pointer-events: auto;
}
```

This allows:
1. Nested elements inside UI panels to inherit parent's pointer-events
2. Empty space in container to pass clicks through to canvas
3. Fine-grained control via element-level styles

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
2. Verify toolbar appears at top-left
3. Click tool buttons → verify tool changes
4. Click empty canvas → verify viewport responds
5. Drag gizmo → verify entity transforms
6. Hover buttons → verify visual feedback

### Pointer Events Testing
```javascript
// In browser console:

// Test 1: UI button receives click
document.querySelector('#editor-tools-toolbar button').click();

// Test 2: Check pointer-events value
getComputedStyle(document.getElementById('editor-ui-container')).pointerEvents
// Should output: "none"

// Test 3: Check container children
getComputedStyle(document.querySelector('#editor-tools-toolbar')).pointerEvents
// Should output: "auto"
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
- Drag-and-drop support for UI panels
- Resizable panels
- Minimizable UI sections
- Custom theme system

### Possible
- Window management for multi-document editing
- Tab groups for organization
- Docking regions (top, left, right, bottom)
- Context menus for UI elements

## References

- [Three.js Documentation](https://threejs.org/docs/)
- [PlayCanvas Editor](https://developer.playcanvas.com/)
- [Babylon.js GUI](https://www.babylonjs-playground.com/)
- [MDN: Pointer Events](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent)
- [MDN: CSS position: absolute](https://developer.mozilla.org/en-US/docs/Web/CSS/position)
