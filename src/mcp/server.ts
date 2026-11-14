import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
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

const server = new Server(
  { name: 'playwright-pom-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

const sessions = new Map<string, BrowserSession>();
let browser: Browser | undefined;

function getInputSchema(tool: GeneratedTool) {
  const properties = Object.fromEntries(tool.parameters.map(parameter => [
    parameter.name,
    { type: parameter.type },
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
  const pageModule = require(tool.modulePath) as Record<string, unknown>;
  const PageObject = pageModule[tool.className];
  if (typeof PageObject !== 'function') {
    throw new Error(`Page object class "${tool.className}" was not found in ${tool.modulePath}.`);
  }
  return new (PageObject as PageObjectConstructor)(page);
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

async function executeTool(tool: GeneratedTool, args: Record<string, unknown>): Promise<string> {
  const { page } = await getSession(tool.project);
  const pageObject = getPageObject(tool, page);

  if (tool.kind === 'read-text' || tool.kind === 'is-visible') {
    const locator = tool.propertyName ? pageObject[tool.propertyName] : undefined;
    if (!isReadableLocator(locator)) {
      throw new Error(`"${tool.propertyName}" did not resolve to a Playwright locator.`);
    }
    if (tool.kind === 'read-text') {
      return (await locator.textContent()) ?? '';
    }
    return String(await locator.isVisible());
  }

  const method = tool.methodName ? pageObject[tool.methodName] : undefined;
  if (typeof method !== 'function') {
    throw new Error(`Method "${tool.methodName}" was not found on ${tool.className}.`);
  }
  const result = await Reflect.apply(method, pageObject, tool.parameters.map(parameter => args[parameter.name]));

  if (typeof result === 'string') return result;
  if (tool.kind === 'navigate') return `Navigated to ${page.url()}`;
  return `Completed ${tool.name}. Current page: ${page.url()}`;
}

function validateArguments(
  tool: GeneratedTool,
  args: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const values = args ?? {};
  for (const parameter of tool.parameters) {
    const value = values[parameter.name];
    if (value === undefined && parameter.required) {
      throw new Error(`Missing required argument "${parameter.name}".`);
    }
    if (value !== undefined && typeof value !== parameter.type) {
      throw new Error(`Argument "${parameter.name}" must be a ${parameter.type}.`);
    }
  }
  for (const name of Object.keys(values)) {
    if (!tool.parameters.some(parameter => parameter.name === name)) {
      throw new Error(`Unexpected argument "${name}".`);
    }
  }
  return values;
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
    const args = validateArguments(tool, request.params.arguments);
    const result = await executeTool(tool, args);
    return { content: [{ type: 'text', text: result }] };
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
