import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
	disablePlayRuntimeLifecycle,
	enablePlayRuntimeLifecycle,
} from '../../../../client/src/0-foundation/foundation/EngineLifecycleManager'

type ToolbarSystem = {
	enabled: boolean
	enable: ReturnType<typeof vi.fn>
	disable: ReturnType<typeof vi.fn>
	setPhysGunCallbacks: ReturnType<typeof vi.fn>
}
type InventoryGridUI = {
	enabled: boolean
	enable: ReturnType<typeof vi.fn>
	disable: ReturnType<typeof vi.fn>
}

function createToolbarSystem(): ToolbarSystem {
	return {
		enabled: false,
		enable: vi.fn(function toolbarEnable(this: ToolbarSystem) {
			this.enabled = true
		}),
		disable: vi.fn(function toolbarDisable(this: ToolbarSystem) {
			this.enabled = false
		}),
		setPhysGunCallbacks: vi.fn(),
	}
}

function createInventoryGridUI(): InventoryGridUI {
	return {
		enabled: false,
		enable: vi.fn(function uiEnable(this: InventoryGridUI) {
			this.enabled = true
		}),
		disable: vi.fn(function uiDisable(this: InventoryGridUI) {
			this.enabled = false
		}),
	}
}

function buildContext(overrides: {
	toolbarSystem?: ToolbarSystem
	inventoryGridUI?: InventoryGridUI
} = {}) {
	const toolbarSystem = overrides.toolbarSystem ?? createToolbarSystem()
	const inventoryGridUI = overrides.inventoryGridUI ?? createInventoryGridUI()

	return {
		playController: { enable: vi.fn(), disable: vi.fn() },
		editorController: { enable: vi.fn(), disable: vi.fn() },
		selectionSystem: { enable: vi.fn(), disable: vi.fn() },
		physGunSystem: { enable: vi.fn(), disable: vi.fn(), activate: vi.fn(), deactivate: vi.fn() },
		pickupSystem: { enable: vi.fn(), disable: vi.fn() },
		inventoryGridManager: { init: vi.fn() },
		inventoryGridUI,
		toolbarSystem,
		preferredRuntimePlayerId: 'player-1',
		networkManager: { getLocalPlayerId: () => 'player-1' },
	}
}

describe('PlayLifecycleToolbar', () => {
	let toolbarSystem: ToolbarSystem
	let inventoryGridUI: InventoryGridUI

	beforeEach(() => {
		toolbarSystem = createToolbarSystem()
		inventoryGridUI = createInventoryGridUI()
		vi.clearAllMocks()
	})

	it('enables toolbar and inventory UI on first play entry', () => {
		const context = buildContext({ toolbarSystem, inventoryGridUI })

		enablePlayRuntimeLifecycle(context, true)

		expect(toolbarSystem.enable).toHaveBeenCalledTimes(1)
		expect(inventoryGridUI.enable).toHaveBeenCalledTimes(1)
		expect(toolbarSystem.setPhysGunCallbacks).toHaveBeenCalledTimes(1)
		expect(toolbarSystem.enabled).toBe(true)
		expect(inventoryGridUI.enabled).toBe(true)
	})

	it('disables toolbar and inventory UI on exit', () => {
		const context = buildContext({ toolbarSystem, inventoryGridUI })
		enablePlayRuntimeLifecycle(context, false)

		disablePlayRuntimeLifecycle(context)

		expect(toolbarSystem.disable).toHaveBeenCalledTimes(1)
		expect(inventoryGridUI.disable).toHaveBeenCalledTimes(1)
		expect(toolbarSystem.enabled).toBe(false)
		expect(inventoryGridUI.enabled).toBe(false)
	})

	it('re-enables cleanly after a play -> exit -> re-entry cycle', () => {
		const context = buildContext({ toolbarSystem, inventoryGridUI })

		enablePlayRuntimeLifecycle(context, false)
		disablePlayRuntimeLifecycle(context)
		enablePlayRuntimeLifecycle(context, false)

		expect(toolbarSystem.enable).toHaveBeenCalledTimes(2)
		expect(toolbarSystem.disable).toHaveBeenCalledTimes(1)
		expect(inventoryGridUI.enable).toHaveBeenCalledTimes(2)
		expect(inventoryGridUI.disable).toHaveBeenCalledTimes(1)
		expect(toolbarSystem.enabled).toBe(true)
		expect(inventoryGridUI.enabled).toBe(true)
	})

	it('does not compound event listeners across re-entries', () => {
		const context = buildContext({ toolbarSystem, inventoryGridUI })

		enablePlayRuntimeLifecycle(context, false)
		disablePlayRuntimeLifecycle(context)
		enablePlayRuntimeLifecycle(context, false)
		disablePlayRuntimeLifecycle(context)
		enablePlayRuntimeLifecycle(context, false)

		expect(toolbarSystem.setPhysGunCallbacks).toHaveBeenCalledTimes(3)
		expect(toolbarSystem.enable).toHaveBeenCalledTimes(3)
		expect(toolbarSystem.disable).toHaveBeenCalledTimes(2)
	})

	it('configures phys gun callbacks on the toolbar', () => {
		const context = buildContext({ toolbarSystem, inventoryGridUI })

		enablePlayRuntimeLifecycle(context, false)

		expect(toolbarSystem.setPhysGunCallbacks).toHaveBeenCalledWith(
			expect.any(Function),
			expect.any(Function),
		)
		const [[activate, deactivate]] = toolbarSystem.setPhysGunCallbacks.mock.calls as [
			[() => void, () => void],
		][]
		activate()
		deactivate()
		expect(context.physGunSystem.activate).toHaveBeenCalledTimes(1)
		expect(context.physGunSystem.deactivate).toHaveBeenCalledTimes(1)
	})
})
