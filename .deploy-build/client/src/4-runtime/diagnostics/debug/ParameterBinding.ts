/**
 * Parameter Binding interface
 * Defines how debug controls interact with engine systems
 */

export interface ParameterBinding {
  id: string;
  name: string;
  type: 'slider' | 'color' | 'button' | 'input' | 'checkbox' | 'select';
  min?: number;
  max?: number;
  step?: number;
  get: () => number | string | boolean;
  set?: (value: number | string | boolean) => void;
  options?: string[];
  getOptions?: () => string[];
  /**
   * Renders the value as text instead of an editable control.
   *
   * A binding with no `set` cannot be changed, and rendering it as a slider or a
   * text field invited the user to try — the value then snapped back on the
   * next refresh, or the typed text was discarded with no message. Anything
   * that reports state rather than commanding it should set this, so the panel
   * says up front that it is showing a value and not accepting one.
   */
  readOnly?: boolean;
  /** Short explanation shown next to a read-only value. */
  readOnlyReason?: string;
}

export interface ParameterGroup {
  name: string;
  parameters: ParameterBinding[];
}

export class ParameterRegistry {
  private groups: Map<string, ParameterGroup> = new Map();

  addGroup(name: string): void {
    if (!this.groups.has(name)) {
      this.groups.set(name, { name, parameters: [] });
    }
  }

  addParameter(groupName: string, binding: ParameterBinding): void {
    this.addGroup(groupName);
    const group = this.groups.get(groupName);
    if (group) {
      group.parameters.push(binding);
    }
  }

  getGroup(name: string): ParameterGroup | undefined {
    return this.groups.get(name);
  }

  getGroups(): ParameterGroup[] {
    return Array.from(this.groups.values());
  }

  getParameter(groupName: string, parameterId: string): ParameterBinding | undefined {
    const group = this.groups.get(groupName);
    return group?.parameters.find((p) => p.id === parameterId);
  }

  clear(): void {
    this.groups.clear();
  }
}

