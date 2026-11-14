const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const pagesRoot = path.join(root, 'src', 'pages');
const outputPath = path.join(root, 'src', 'mcp', 'generated-tools.ts');
const projectEntrypoints = new Map();

function toSnakeCase(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
}

function getParameterType(parameter) {
  if (!parameter.type) {
    if (parameter.initializer && ts.isStringLiteral(parameter.initializer)) return 'string';
    if (parameter.initializer && ts.isNumericLiteral(parameter.initializer)) return 'number';
    if (parameter.initializer && (parameter.initializer.kind === ts.SyntaxKind.TrueKeyword ||
        parameter.initializer.kind === ts.SyntaxKind.FalseKeyword)) return 'boolean';
    return null;
  }

  if (parameter.type.kind === ts.SyntaxKind.StringKeyword) return 'string';
  if (parameter.type.kind === ts.SyntaxKind.NumberKeyword) return 'number';
  if (parameter.type.kind === ts.SyntaxKind.BooleanKeyword) return 'boolean';
  return null;
}

function getDescription(node, fallback) {
  const comment = node.jsDoc
    ?.map(documentation => documentation.comment)
    .filter(Boolean)
    .join(' ')
    .trim();
  return comment || fallback;
}

function getPageFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return getPageFiles(entryPath);
      return entry.isFile() &&
        entry.name.endsWith('.page.ts') &&
        !entry.name.endsWith('.d.ts')
        ? [entryPath]
        : [];
    });
}

function isPublic(node) {
  return !node.modifiers?.some(modifier =>
    modifier.kind === ts.SyntaxKind.PrivateKeyword ||
    modifier.kind === ts.SyntaxKind.ProtectedKeyword ||
    modifier.kind === ts.SyntaxKind.StaticKeyword,
  );
}

function isExported(node) {
  return Boolean(node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

function getToolsForPage(filePath) {
  const relativePath = path.relative(pagesRoot, filePath);
  const project = relativePath.split(path.sep)[0];
  if (!project || !project.startsWith('project_')) return [];

  const sourceFile = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const modulePath = path.relative(
    path.dirname(outputPath),
    filePath.replace(/\.ts$/, ''),
  ).split(path.sep).join('/');
  const tools = [];

  for (const statement of sourceFile.statements) {
    if (!ts.isClassDeclaration(statement) ||
        !statement.name ||
        !isExported(statement) ||
        !isPublic(statement) ||
        statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AbstractKeyword)) continue;
    const className = statement.name.text;
    if (!projectEntrypoints.has(project)) {
      projectEntrypoints.set(project, { modulePath, className });
    }

    for (const member of statement.members) {
      if (ts.isMethodDeclaration(member) && member.body && member.name &&
          ts.isIdentifier(member.name) && isPublic(member) &&
          member.name.text !== 'constructor') {
        const parameters = member.parameters.map(parameter => ({
          name: ts.isIdentifier(parameter.name) ? parameter.name.text : null,
          type: getParameterType(parameter),
          required: !parameter.questionToken && !parameter.initializer,
          rest: Boolean(parameter.dotDotDotToken),
        }));
        if (parameters.some(parameter => !parameter.name || !parameter.type || parameter.rest)) continue;

        const methodName = member.name.text;
        const description = getDescription(
          member,
          `Run ${methodName} on the ${className} page object for ${project}.`,
        );
        tools.push({
          name: `${project}_${toSnakeCase(path.basename(filePath, '.page.ts'))}_${toSnakeCase(methodName)}`,
          description,
          project,
          modulePath,
          className,
          kind: 'action',
          methodName,
          parameters: parameters.map(({ name, type, required }) => ({ name, type, required })),
        });
      } else if (
        ts.isGetAccessorDeclaration(member) &&
        member.name &&
        ts.isIdentifier(member.name) &&
        isPublic(member) &&
        member.type &&
        ts.isTypeReferenceNode(member.type) &&
        ts.isIdentifier(member.type.typeName) &&
        member.type.typeName.text === 'Locator'
      ) {
        const propertyName = member.name.text;
        const description = getDescription(
          member,
          `Read the ${propertyName} locator from the ${className} page object for ${project}.`,
        );
        const baseName = `${project}_${toSnakeCase(propertyName)}`;
        for (const operation of ['text', 'visible']) {
          tools.push({
            name: `${baseName}_${operation}`,
            description: `${description} Returns the locator's ${operation === 'text' ? 'text content' : 'visibility'}.`,
            project,
            modulePath,
            className,
            kind: operation === 'text' ? 'read-text' : 'is-visible',
            propertyName,
            parameters: [],
          });
        }
      }
    }

  }

  return tools;
}

if (!fs.existsSync(pagesRoot)) {
  throw new Error(`Page object directory not found: ${pagesRoot}`);
}

const tools = getPageFiles(pagesRoot)
  .sort((left, right) => left.localeCompare(right))
  .flatMap(getToolsForPage);

for (const [project, entrypoint] of projectEntrypoints) {
  tools.push({
    name: `${project}_navigate`,
    description: `Navigate the ${project} browser session to a URL before using its page object tools.`,
    project,
    ...entrypoint,
    kind: 'navigate',
    methodName: 'navigateTo',
    parameters: [{ name: 'url', type: 'string', required: true }],
  });
}

const names = new Set();
for (const tool of tools) {
  if (names.has(tool.name)) throw new Error(`Duplicate generated MCP tool name: ${tool.name}`);
  names.add(tool.name);
}
if (tools.length === 0) throw new Error('No supported page object tools were found.');

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
const content = [
  '// Generated by `npm run mcp:generate`. Do not edit by hand.',
  "import type { GeneratedTool } from './types';",
  '',
  `export const generatedTools: GeneratedTool[] = ${JSON.stringify(tools, null, 2)};`,
  '',
].join('\n');
fs.writeFileSync(outputPath, content);
console.log(`Generated ${tools.length} MCP tools from page objects.`);
