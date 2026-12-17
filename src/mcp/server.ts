import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { EnvConfig } from '../config/env.config';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { generatedTools } from './generated-tools';
import type { GeneratedTool } from './types';

interface BrowserSession {
  context: BrowserContext;
  page: Page;
}

type PageObjectConstructor = new (page: Page) => Record<string, unknown>;

interface ReadableLocator {
  textContent(): Promise<string | null>;
  isVisible(): Promise<boolean>;
}

interface LoginVerificationEvidence {
  status: 'passed';
  assertion: string;
  expectedHeading: string;
  expectedUrlIncludes: string;
  observedHeading: string;
  finalUrl: string;
  pageTitle: string;
  screenshotBase64: string;
}

interface McpToolResult {
  text: string;
  image?: {
    data: string;
    mimeType: 'image/png';
  };
}

const server = new Server(
  { name: 'playwright-pom-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

const sessions = new Map<string, BrowserSession>();
let browser: Browser | undefined;
const repositoryRoot = path.resolve(__dirname, '../..');
const MAX_TEST_OUTPUT = 60_000;

function getInputSchema(tool: GeneratedTool) {
  const properties = Object.fromEntries(tool.parameters.map(parameter => [
    parameter.name,
    {
      type: parameter.type,
      ...(parameter.description && { description: parameter.description }),
      ...(parameter.enum && { enum: parameter.enum }),
      ...(parameter.items && { items: { type: parameter.items } }),
    },
  ]));
  const required = tool.parameters
    .filter(parameter => parameter.required)
    .map(parameter => parameter.name);
  return {
    type: 'object' as const,
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

async function getSession(project: string): Promise<BrowserSession> {
  if (!browser) browser = await chromium.launch({ headless: true });
  const existingSession = sessions.get(project);
  if (existingSession) return existingSession;

  const context = await browser.newContext();
  const session = { context, page: await context.newPage() };
  sessions.set(project, session);
  return session;
}

function getPageObject(tool: GeneratedTool, page: Page): Record<string, unknown> {
  if (!tool.modulePath || !tool.className) {
    throw new Error(`Tool "${tool.name}" does not refer to a page object.`);
  }
  const pageModule = require(tool.modulePath) as Record<string, unknown>;
  const PageObject = tool.isDefault ? pageModule.default : pageModule[tool.className];
  if (typeof PageObject !== 'function') {
    throw new Error(`Page object class "${tool.className}" was not found in ${tool.modulePath}.`);
  }
  return new (PageObject as PageObjectConstructor)(page);
}

function runTestCase(tool: GeneratedTool): Promise<string> {
  if (!tool.testFile) throw new Error(`Tool "${tool.name}" has no testcase file.`);
  if (!tool.playwrightProject) throw new Error(`Tool "${tool.name}" has no Playwright project profile.`);
  const testFile = path.resolve(repositoryRoot, tool.testFile);
  const testsDirectory = path.resolve(repositoryRoot, 'src', 'tests');
  if (!testFile.startsWith(`${testsDirectory}${path.sep}`)) {
    throw new Error(`Testcase path is outside src/tests: ${tool.testFile}`);
  }

  const cliPath = path.join(repositoryRoot, 'node_modules', '@playwright', 'test', 'cli.js');
  const child = spawn(
    process.execPath,
    [cliPath, 'test', tool.testFile, `--project=${tool.playwrightProject}`, '--reporter=line'],
    { cwd: repositoryRoot, windowsHide: true },
  );

  return new Promise((resolve, reject) => {
    let output = '';
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error(`Playwright testcase timed out after 180 seconds.\n${output}`));
    }, 180_000);

    function appendOutput(chunk: Buffer): void {
      output = `${output}${chunk.toString()}`.slice(-MAX_TEST_OUTPUT);
    }

    function finish(error?: Error, result?: string): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result ?? '');
    }

    child.stdout.on('data', appendOutput);
    child.stderr.on('data', appendOutput);
    child.once('error', error => finish(error));
    child.once('close', (code, signal) => {
      if (code === 0) {
        finish(undefined, output.trim() || `Passed ${tool.testFile}.`);
        return;
      }
      finish(new Error(
        `Playwright testcase failed${signal ? ` (${signal})` : ` with exit code ${code}`}.\n${output.trim()}`,
      ));
    });
  });
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isReadableLocator(value: unknown): value is ReadableLocator {
  return typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'textContent') === 'function' &&
    typeof Reflect.get(value, 'isVisible') === 'function';
}

function isLoginVerificationEvidence(value: unknown): value is LoginVerificationEvidence {
  if (typeof value !== 'object' || value === null) return false;
  return Reflect.get(value, 'status') === 'passed' &&
    typeof Reflect.get(value, 'assertion') === 'string' &&
    typeof Reflect.get(value, 'expectedHeading') === 'string' &&
    typeof Reflect.get(value, 'expectedUrlIncludes') === 'string' &&
    typeof Reflect.get(value, 'observedHeading') === 'string' &&
    typeof Reflect.get(value, 'finalUrl') === 'string' &&
    typeof Reflect.get(value, 'pageTitle') === 'string' &&
    typeof Reflect.get(value, 'screenshotBase64') === 'string';
}

async function executeTool(tool: GeneratedTool, args: Record<string, unknown>): Promise<McpToolResult> {
  if (tool.kind === 'run-test') return { text: await runTestCase(tool) };

  const { page } = await getSession(tool.project);
  const pageObject = getPageObject(tool, page);

  if (tool.kind === 'read-text' || tool.kind === 'is-visible') {
    const locator = tool.propertyName ? pageObject[tool.propertyName] : undefined;
    if (!isReadableLocator(locator)) {
      throw new Error(`"${tool.propertyName}" did not resolve to a Playwright locator.`);
    }
    if (tool.kind === 'read-text') {
      return { text: (await locator.textContent()) ?? '' };
    }
    return { text: String(await locator.isVisible()) };
  }

  const method = tool.methodName ? pageObject[tool.methodName] : undefined;
  if (typeof method !== 'function') {
    throw new Error(`Method "${tool.methodName}" was not found on ${tool.className}.`);
  }
  const methodParameters = tool.methodParameters ?? tool.parameters;
  const result = await Reflect.apply(method, pageObject, methodParameters.map(parameter => args[parameter.name]));

  if (tool.kind === 'testcase-workflow') {
    if (!isLoginVerificationEvidence(result)) {
      throw new Error(`Testcase "${tool.name}" returned no verifiable success evidence.`);
    }
    return {
      text: [
        `PASS: Markdown testcase "${tool.testcaseTitle ?? tool.name}" completed successfully.`,
        `Testcase source: ${tool.testcasePath ?? 'unknown'}.`,
        `Assertion: ${result.assertion}.`,
        `Expected heading: "${result.expectedHeading}".`,
        `Expected URL contains: "${result.expectedUrlIncludes}".`,
        `Observed heading: "${result.observedHeading}".`,
        `Page title: "${result.pageTitle}".`,
        `Final URL: ${result.finalUrl}`,
      ].join('\n'),
      image: {
        data: result.screenshotBase64,
        mimeType: 'image/png',
      },
    };
  }

  if (typeof result === 'string') return { text: result };
  if (typeof result === 'boolean' || typeof result === 'number') {
    return { text: `${tool.name} returned ${result}. Current page: ${page.url()}` };
  }
  if (tool.kind === 'navigate') return { text: `Navigated to ${page.url()}` };
  return { text: `Completed ${tool.name}. Current page: ${page.url()}` };
}

function validateArguments(
  tool: GeneratedTool,
  args: Record<string, unknown> | undefined,
  parameters = tool.parameters,
): Record<string, unknown> {
  const values = args ?? {};
  for (const parameter of parameters) {
    const value = values[parameter.name];
    if (value === undefined && parameter.required) {
      throw new Error(`Missing required argument "${parameter.name}".`);
    }
    if (value === undefined) continue;

    if (parameter.type === 'array') {
      if (!Array.isArray(value)) {
        throw new Error(`Argument "${parameter.name}" must be an array.`);
      }
      if (parameter.items && value.some(item => typeof item !== parameter.items)) {
        throw new Error(`Every item in "${parameter.name}" must be a ${parameter.items}.`);
      }
    } else if (typeof value !== parameter.type) {
      throw new Error(`Argument "${parameter.name}" must be a ${parameter.type}.`);
    }

    if (parameter.enum && !parameter.enum.some(option => option === value)) {
      throw new Error(`Argument "${parameter.name}" must be one of: ${parameter.enum.join(', ')}.`);
    }
  }
  for (const name of Object.keys(values)) {
    if (!parameters.some(parameter => parameter.name === name)) {
      throw new Error(`Unexpected argument "${name}".`);
    }
  }
  return values;
}

function resolveConfiguredArguments(
  tool: GeneratedTool,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (tool.kind !== 'testcase-workflow') return args;
  const resolved = { ...args };
  if (tool.configSection && tool.configMap) {
    const config = EnvConfig[tool.configSection];
    for (const parameter of tool.parameters) {
      if (resolved[parameter.name] !== undefined) continue;

      const configKey = tool.configMap[parameter.name];
      if (!configKey || !Object.hasOwn(config, configKey)) {
        throw new Error(`No EnvConfig mapping found for testcase input "${parameter.name}".`);
      }
      const value = Reflect.get(config, configKey);
      if (typeof value !== parameter.type) {
        throw new Error(
          `EnvConfig.${tool.configSection}.${configKey} must be a ${parameter.type} ` +
          `to supply testcase input "${parameter.name}".`,
        );
      }
      resolved[parameter.name] = value;
    }
  }
  for (const [parameterName, value] of Object.entries(tool.testcaseDefaults ?? {})) {
    resolved[parameterName] ??= value;
  }
  return resolved;
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: generatedTools.map(tool => ({
    name: tool.name,
    description: tool.description,
    inputSchema: getInputSchema(tool),
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async request => {
  const tool = generatedTools.find(candidate => candidate.name === request.params.name);
  if (!tool) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool "${request.params.name}".` }],
    };
  }
  try {
    const suppliedArgs = validateArguments(tool, request.params.arguments);
    const args = resolveConfiguredArguments(tool, suppliedArgs);
    validateArguments(tool, args, tool.methodParameters ?? tool.parameters);
    const result = await executeTool(tool, args);
    return {
      content: [
        { type: 'text', text: result.text },
        ...(result.image ? [{ type: 'image' as const, ...result.image }] : []),
      ],
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: 'text', text: getErrorMessage(error) }],
    };
  }
});

async function closeResources(): Promise<void> {
  const activeBrowser = browser;
  sessions.clear();
  browser = undefined;
  await activeBrowser?.close();
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  process.stdin.once('end', () => {
    void closeResources().catch(error => {
      console.error(`Playwright MCP cleanup failed: ${getErrorMessage(error)}`);
    });
  });
  await server.connect(transport);
}

main().catch(error => {
  console.error(`Playwright MCP server failed to start: ${getErrorMessage(error)}`);
  process.exitCode = 1;
});
