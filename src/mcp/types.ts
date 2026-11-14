export type ToolParameterType = 'string' | 'number' | 'boolean';

export interface GeneratedTool {
  name: string;
  description: string;
  project: string;
  modulePath: string;
  className: string;
  kind: 'action' | 'navigate' | 'read-text' | 'is-visible';
  methodName?: string;
  propertyName?: string;
  parameters: Array<{
    name: string;
    type: ToolParameterType;
    required: boolean;
  }>;
}
