export type ToolPrimitiveType = 'string' | 'number' | 'boolean';
export type ToolParameterType = ToolPrimitiveType | 'array';
export type ToolParameterValue = string | number | boolean;

export interface GeneratedToolParameter {
  name: string;
  type: ToolParameterType;
  required: boolean;
  description?: string;
  enum?: ToolParameterValue[];
  items?: ToolPrimitiveType;
}

export interface GeneratedTool {
  name: string;
  description: string;
  project: string;
  modulePath?: string;
  className?: string;
  isDefault?: boolean;
  kind: 'action' | 'navigate' | 'read-text' | 'is-visible' | 'run-test' | 'testcase-workflow';
  methodName?: string;
  methodParameters?: GeneratedToolParameter[];
  propertyName?: string;
  testFile?: string;
  testcasePath?: string;
  testcaseTitle?: string;
  testcaseDefaults?: Record<string, string>;
  configSection?: 'project1' | 'project2';
  configMap?: Record<string, string>;
  playwrightProject?: string;
  parameters: GeneratedToolParameter[];
}
