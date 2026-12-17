'use strict';

/**
 * Generates src/mcp/generated-tools.ts from the Playwright page objects.
 *
 * What it exposes (a class's OWN members only, not those inherited from BasePage):
 *   - public methods with supported parameters      -> "action" tool
 *   - public Locator getters/properties             -> "<...>_text" and "<...>_visible" tools
 *   - one "<project>_navigate" per project (needs a class with navigateTo, own or inherited)
 *
 * Control via JSDoc:
 *   @mcpIgnore  on a class or member -> not exposed
 *   @mcp        on a class or member -> exposed (only needed with --opt-in)
 *
 * Usage:
 *   node scripts/generate-mcp-tools.cjs            # exposes everything public
 *   node scripts/generate-mcp-tools.cjs --opt-in   # only what is marked with @mcp
 */

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

if (typeof ts.createProgram !== 'function' || !ts.SyntaxKind) {
  throw new Error(
    `This script needs the TypeScript JS API (typescript@5.x or 6.x). ` +
    `The installed version (${ts.version ?? 'unknown'}) does not expose it; ` +
    `pin a compatible version in devDependencies.`,
  );
}

const root = path.resolve(__dirname, '..');
const pagesRoot = path.join(root, 'src', 'pages');
const testsRoot = path.join(root, 'src', 'tests');
const testCasesRoot = path.join(root, 'src', 'testcases');
const outputPath = path.join(root, 'src', 'mcp', 'generated-tools.ts');

const MAX_TOOL_NAME_LENGTH = 64;
const VALID_TOOL_NAME = /^[a-zA-Z0-9_-]+$/;
const OPT_IN = process.argv.includes('--opt-in') || process.env.MCP_OPT_IN === '1';
// Spec-runner tools compete with testcase tools for local models, so they are opt-in.
const INCLUDE_SPEC_TOOLS = process.argv.includes('--with-spec-tools') || process.env.MCP_SPEC_TOOLS === '1';
const RISKY_NAME = /(delete|remove|destroy|drop|purge|wipe|reset)/i;
const LOCATOR_FACTORY = /^this\.(?:[\w$]+\.)*(?:locator|getBy[A-Z]\w*)\(/;

const projectEntrypoints = new Map();
const skipped = [];
const warnings = [];

// ---------------------------------------------------------------------------
// General utilities
// ---------------------------------------------------------------------------

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toSnakeCase(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function getPageFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return getPageFiles(entryPath);
      return entry.isFile() && entry.name.endsWith('.page.ts') ? [entryPath] : [];
    });
}

function getProjectName(filePath) {
  const project = path.relative(pagesRoot, filePath).split(path.sep)[0];
  return project && project.startsWith('project_') ? project : null;
}

function getTestFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return getTestFiles(entryPath);
      return entry.isFile() && entry.name.endsWith('.spec.ts') ? [entryPath] : [];
    });
}

function getTestCaseFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return getTestCaseFiles(entryPath);
      return entry.isFile() && entry.name.endsWith('.testcase.md') ? [entryPath] : [];
    });
}

function parseTestCase(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) throw new Error(`${filePath}: expected YAML-style front matter between --- lines.`);

  const metadata = {};
  for (const [index, line] of match[1].split(/\r?\n/).entries()) {
    const field = line.match(/^([a-zA-Z]+):\s*(.*?)\s*$/);
    if (!field) throw new Error(`${filePath}:${index + 2}: invalid testcase metadata.`);
    if (metadata[field[1]]) throw new Error(`${filePath}: duplicate metadata field "${field[1]}".`);
    metadata[field[1]] = field[2];
  }

  for (const field of ['project', 'pageObject', 'class', 'method']) {
    if (!metadata[field]) throw new Error(`${filePath}: missing required metadata "${field}".`);
  }

  const project = path.relative(testCasesRoot, filePath).split(path.sep)[0];
  if (!project || !project.startsWith('project_') || project !== metadata.project) {
    throw new Error(`${filePath}: testcase folder must match its project metadata.`);
  }
  if (path.basename(metadata.pageObject) !== metadata.pageObject ||
      !metadata.pageObject.endsWith('.page.ts')) {
    throw new Error(`${filePath}: "pageObject" must be a .page.ts file name.`);
  }

  const pageFile = path.join(pagesRoot, project, metadata.pageObject);
  if (!fs.existsSync(pageFile)) {
    throw new Error(`${filePath}: page object file not found: ${toPosix(path.relative(root, pageFile))}.`);
  }

  const titleMatch = match[2].match(/^#\s+(.+?)\s*$/m);
  if (!titleMatch) throw new Error(`${filePath}: testcase body must have a Markdown title.`);
  const description = match[2]
    .replace(/^#\s+.+?$\r?\n?/m, '')
    .replace(/^\s*#+\s*/gm, '')
    .replace(/^\s*(?:[-*]|\d+\.)\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!description) throw new Error(`${filePath}: testcase needs a natural-language description.`);

  const configMap = {};
  if (metadata.configMap) {
    for (const mapping of metadata.configMap.split(',')) {
      const [parameterName, configKey, ...extra] = mapping.split('=').map(value => value.trim());
      if (!parameterName || !configKey || extra.length > 0) {
        throw new Error(`${filePath}: invalid configMap entry "${mapping}". Expected parameter=configKey.`);
      }
      if (!/^[a-zA-Z_$][\w$]*$/.test(parameterName) ||
          !/^[a-zA-Z_$][\w$]*$/.test(configKey)) {
        throw new Error(`${filePath}: invalid configMap entry "${mapping}". Use identifier names.`);
      }
      if (configMap[parameterName]) {
        throw new Error(`${filePath}: duplicate configMap entry for "${parameterName}".`);
      }
      configMap[parameterName] = configKey;
    }
  }

  const defaults = {};
  if (metadata.defaults) {
    for (const mapping of metadata.defaults.split(',')) {
      const separator = mapping.indexOf('=');
      const parameterName = separator < 0 ? '' : mapping.slice(0, separator).trim();
      const value = separator < 0 ? '' : mapping.slice(separator + 1).trim();
      if (!parameterName || !value) {
        throw new Error(`${filePath}: invalid defaults entry "${mapping}". Expected parameter=value.`);
      }
      if (!/^[a-zA-Z_$][\w$]*$/.test(parameterName)) {
        throw new Error(`${filePath}: invalid defaults parameter "${parameterName}".`);
      }
      if (Object.hasOwn(defaults, parameterName)) {
        throw new Error(`${filePath}: duplicate defaults entry for "${parameterName}".`);
      }
      defaults[parameterName] = value;
    }
  }

  if (metadata.config && !['project1', 'project2'].includes(metadata.config)) {
    throw new Error(`${filePath}: unsupported config "${metadata.config}".`);
  }
  if (metadata.config && metadata.config !== project.replace('_', '')) {
    throw new Error(`${filePath}: config "${metadata.config}" does not match project "${project}".`);
  }

  return {
    project,
    title: titleMatch[1],
    description,
    pageFile,
    className: metadata.class,
    methodName: metadata.method,
    testcasePath: toPosix(path.relative(root, filePath)),
    tool: metadata.tool,
    configSection: metadata.config,
    configMap,
    defaults,
  };
}

function getPlaywrightProject(filePath) {
  const [project, suite] = path.relative(testsRoot, filePath).split(path.sep);
  if (project === 'project_1') return 'project_1';
  if (project === 'project_2' && ['anonymous', 'auth'].includes(suite)) {
    return `project_2_${suite}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// TypeScript program (needed to resolve inheritance, e.g. navigateTo in BasePage)
// ---------------------------------------------------------------------------

function createProgram(files) {
  let options = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution:
      ts.ModuleResolutionKind.Bundler ??
      ts.ModuleResolutionKind.Node10 ??
      ts.ModuleResolutionKind.NodeJs,
    esModuleInterop: true,
  };

  const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
  if (configPath) {
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) {
      warnings.push(`Could not read ${configPath}; using default compiler options.`);
    } else {
      options = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath)).options;
    }
  }

  options = { ...options, noEmit: true, skipLibCheck: true, composite: false, incremental: false };
  const host = ts.createCompilerHost(options, true);
  return ts.createProgram({ rootNames: files, options, host });
}

// ---------------------------------------------------------------------------
// Modifiers and JSDoc
// ---------------------------------------------------------------------------

function hasModifier(node, kind) {
  return Boolean(node.modifiers?.some(modifier => modifier.kind === kind));
}

function isPublic(node) {
  return !node.modifiers?.some(modifier =>
    modifier.kind === ts.SyntaxKind.PrivateKeyword ||
    modifier.kind === ts.SyntaxKind.ProtectedKeyword ||
    modifier.kind === ts.SyntaxKind.StaticKeyword,
  );
}

function hasTag(node, tagName) {
  return ts.getJSDocTags(node).some(tag => tag.tagName.text === tagName);
}

function isExposed(member, classNode) {
  if (hasTag(member, 'mcpIgnore')) return false;
  if (OPT_IN) return hasTag(member, 'mcp') || hasTag(classNode, 'mcp');
  return true;
}

function cleanText(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function getDescription(node, fallback) {
  // `jsDoc` is not in TS's public typings but is stable; guarded in case it changes.
  const docs = Array.isArray(node.jsDoc) ? node.jsDoc : [];
  const text = cleanText(
    docs.map(doc => ts.getTextOfJSDocComment(doc.comment) ?? '').filter(Boolean).join(' '),
  );
  return text || fallback;
}

function getParameterDescription(parameter) {
  const tag = ts.getJSDocParameterTags(parameter)[0];
  const text = tag ? ts.getTextOfJSDocComment(tag.comment) : undefined;
  return text ? cleanText(text).replace(/^[-–—]\s*/, '') : undefined;
}

// ---------------------------------------------------------------------------
// Parameter type analysis
// ---------------------------------------------------------------------------

function isNullishType(node) {
  return node.kind === ts.SyntaxKind.UndefinedKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword);
}

function getLiteralValue(node) {
  if (!ts.isLiteralTypeNode(node)) return null;
  const { literal } = node;
  if (ts.isStringLiteral(literal) || ts.isNoSubstitutionTemplateLiteral(literal)) {
    return { type: 'string', value: literal.text };
  }
  if (ts.isNumericLiteral(literal)) return { type: 'number', value: Number(literal.text) };
  if (ts.isPrefixUnaryExpression(literal) &&
      literal.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(literal.operand)) {
    return { type: 'number', value: -Number(literal.operand.text) };
  }
  return null;
}

function getPrimitiveKeyword(node) {
  if (node.kind === ts.SyntaxKind.StringKeyword) return 'string';
  if (node.kind === ts.SyntaxKind.NumberKeyword) return 'number';
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return 'boolean';
  return null;
}

/** Returns { schema, optional } or { reason } if the type cannot be represented. */
function analyzeTypeNode(typeNode) {
  let node = typeNode;
  while (ts.isParenthesizedTypeNode(node)) node = node.type;

  const primitive = getPrimitiveKeyword(node);
  if (primitive) return { schema: { type: primitive }, optional: false };

  const literal = getLiteralValue(node);
  if (literal) return { schema: { type: literal.type, enum: [literal.value] }, optional: false };

  if (ts.isArrayTypeNode(node) ||
      (ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        ['Array', 'ReadonlyArray'].includes(node.typeName.text) &&
        node.typeArguments?.length === 1)) {
    const element = ts.isArrayTypeNode(node) ? node.elementType : node.typeArguments[0];
    const items = getPrimitiveKeyword(element);
    return items
      ? { schema: { type: 'array', items }, optional: false }
      : { reason: `array with unsupported element type (${element.getText()})` };
  }

  if (ts.isUnionTypeNode(node)) {
    let optional = false;
    const members = node.types.filter(member => {
      if (isNullishType(member)) {
        optional = true;
        return false;
      }
      return true;
    });

    if (members.length === 0) return { reason: 'empty type' };
    if (members.length === 1) {
      const inner = analyzeTypeNode(members[0]);
      return inner.reason ? inner : { schema: inner.schema, optional: optional || inner.optional };
    }

    let kind = null;
    const values = [];
    for (const member of members) {
      const value = getLiteralValue(member);
      if (!value) return { reason: `unsupported union (${node.getText()})` };
      if (kind && kind !== value.type) return { reason: 'mixed literal union' };
      kind = value.type;
      values.push(value.value);
    }
    return { schema: { type: kind, enum: values }, optional };
  }

  return { reason: `unsupported type (${node.getText()})` };
}

function inferTypeFromInitializer(initializer) {
  if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) return 'string';
  if (ts.isNumericLiteral(initializer)) return 'number';
  if (ts.isPrefixUnaryExpression(initializer) &&
      initializer.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(initializer.operand)) return 'number';
  if (initializer.kind === ts.SyntaxKind.TrueKeyword ||
      initializer.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
  return null;
}

/** Returns { parameter } or { reason }; { skip: true } for the `this` pseudo-parameter. */
function analyzeParameter(parameter) {
  if (!ts.isIdentifier(parameter.name)) return { reason: 'destructured parameter' };
  const name = parameter.name.text;
  if (name === 'this') return { skip: true };
  if (parameter.dotDotDotToken) return { reason: `rest parameter "${name}"` };

  let analysis;
  if (parameter.type) {
    analysis = analyzeTypeNode(parameter.type);
  } else if (parameter.initializer) {
    const inferred = inferTypeFromInitializer(parameter.initializer);
    analysis = inferred
      ? { schema: { type: inferred }, optional: false }
      : { reason: 'could not infer the type from the default value' };
  } else {
    analysis = { reason: 'no type annotation' };
  }
  if (analysis.reason) return { reason: `parameter "${name}": ${analysis.reason}` };

  const description = getParameterDescription(parameter);
  const { type, enum: enumValues, items } = analysis.schema;
  return {
    parameter: {
      name,
      type,
      required: !parameter.questionToken && !parameter.initializer && !analysis.optional,
      ...(description && { description }),
      ...(enumValues && { enum: enumValues }),
      ...(items && { items }),
    },
  };
}

// ---------------------------------------------------------------------------
// Locator detection (getters and properties)
// ---------------------------------------------------------------------------

function isLocatorTypeNode(typeNode) {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return false;
  const name = typeNode.typeName;
  return (ts.isIdentifier(name) && name.text === 'Locator') ||
    (ts.isQualifiedName(name) && name.right.text === 'Locator');
}

function isLocatorExpression(expression) {
  return Boolean(expression) && LOCATOR_FACTORY.test(cleanText(expression.getText()));
}

function isLocatorMember(member) {
  if (ts.isGetAccessorDeclaration(member)) {
    if (member.type) return isLocatorTypeNode(member.type);
    // No explicit type: accepted if the only return is this.page.locator(...) / getBy*(...)
    const returns = (member.body?.statements ?? []).filter(ts.isReturnStatement);
    return returns.length === 1 && isLocatorExpression(returns[0].expression);
  }
  if (ts.isPropertyDeclaration(member)) {
    if (member.type) return isLocatorTypeNode(member.type);
    return isLocatorExpression(member.initializer);
  }
  return false;
}

// ---------------------------------------------------------------------------
// navigateTo (incluye herencia, ej. BasePage)
// ---------------------------------------------------------------------------

function hasNavigateTo(classNode, checker) {
  const symbol = checker.getSymbolAtLocation(classNode.name);
  if (!symbol) return false;

  const property = checker.getDeclaredTypeOfSymbol(symbol).getProperty('navigateTo');
  if (!property) return false;

  const isHidden = (property.declarations ?? []).some(declaration =>
    ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));
  if (isHidden) return false;

  return checker
    .getTypeOfSymbolAtLocation(property, classNode)
    .getCallSignatures()
    .some(signature => signature.getParameters().length >= 1);
}

// ---------------------------------------------------------------------------
// Per-file tool generation
// ---------------------------------------------------------------------------

function assertNoSyntaxErrors(program, sourceFile) {
  const diagnostics = program.getSyntacticDiagnostics(sourceFile);
  if (diagnostics.length === 0) return;
  const details = diagnostics.map(diagnostic => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    return `  ${toPosix(path.relative(root, sourceFile.fileName))}:${line + 1} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;
  });
  throw new Error(`Syntax errors in page objects:\n${details.join('\n')}`);
}

function describeLocation(sourceFile, node, label) {
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `${toPosix(path.relative(root, sourceFile.fileName))}:${line + 1} ${label}`;
}

function getToolsForPage(filePath, program, checker) {
  const project = getProjectName(filePath);
  const sourceFile = program.getSourceFile(filePath);
  if (!project) return [];
  if (!sourceFile) throw new Error(`TypeScript could not load ${filePath}`);
  assertNoSyntaxErrors(program, sourceFile);

  const modulePath = toPosix(path.relative(path.dirname(outputPath), filePath.replace(/\.ts$/, '')));
  const pageName = toSnakeCase(path.basename(filePath, '.page.ts'));
  const tools = [];

  for (const statement of sourceFile.statements) {
    if (!ts.isClassDeclaration(statement) ||
        !statement.name ||
        !hasModifier(statement, ts.SyntaxKind.ExportKeyword) ||
        hasModifier(statement, ts.SyntaxKind.AbstractKeyword) ||
        hasTag(statement, 'mcpIgnore')) continue;

    const className = statement.name.text;
    const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
    const classInfo = { modulePath, className, ...(isDefault && { isDefault: true }) };

    if (!projectEntrypoints.has(project) && hasNavigateTo(statement, checker)) {
      projectEntrypoints.set(project, classInfo);
    }

    for (const member of statement.members) {
      if (!member.name || !ts.isIdentifier(member.name) || !isPublic(member) || !isExposed(member, statement)) continue;
      const memberName = member.name.text;

      if (ts.isMethodDeclaration(member) && member.body) {
        const parameters = [];
        let reason = null;
        for (const parameter of member.parameters) {
          const result = analyzeParameter(parameter);
          if (result.skip) continue;
          if (result.reason) {
            reason = result.reason;
            break;
          }
          parameters.push(result.parameter);
        }
        if (reason) {
          skipped.push({ where: describeLocation(sourceFile, member, `${className}.${memberName}()`), reason });
          continue;
        }
        if (RISKY_NAME.test(memberName)) {
          warnings.push(`${describeLocation(sourceFile, member, `${className}.${memberName}()`)} looks destructive and is exposed as a tool (use @mcpIgnore or --opt-in).`);
        }

        tools.push({
          name: `${project}_${pageName}_${toSnakeCase(memberName)}`,
          description: getDescription(member, `Run ${memberName} on the ${className} page object for ${project}.`),
          project,
          ...classInfo,
          kind: 'action',
          methodName: memberName,
          parameters,
        });
      } else if ((ts.isGetAccessorDeclaration(member) || ts.isPropertyDeclaration(member)) && isLocatorMember(member)) {
        const description = getDescription(member, `Read the ${memberName} locator from the ${className} page object for ${project}.`);
        const baseName = `${project}_${pageName}_${toSnakeCase(memberName)}`;
        for (const operation of ['text', 'visible']) {
          tools.push({
            name: `${baseName}_${operation}`,
            description: `${description} Returns the locator's ${operation === 'text' ? 'text content' : 'visibility'}.`,
            project,
            ...classInfo,
            kind: operation === 'text' ? 'read-text' : 'is-visible',
            propertyName: memberName,
            parameters: [],
          });
        }
      }
    }
  }

  return tools;
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

if (!fs.existsSync(pagesRoot)) {
  throw new Error(`Page object directory not found: ${pagesRoot}`);
}

const pageFiles = getPageFiles(pagesRoot)
  .filter(file => getProjectName(file))
  .sort((left, right) => compareStrings(toPosix(left), toPosix(right)));

const program = createProgram(pageFiles);
const checker = program.getTypeChecker();

const tools = pageFiles.flatMap(file => getToolsForPage(file, program, checker));

const testCaseFiles = getTestCaseFiles(testCasesRoot)
  .sort((left, right) => compareStrings(toPosix(left), toPosix(right)));

const testcaseTools = [];

for (const filePath of testCaseFiles) {
  const testcase = parseTestCase(filePath);
  const modulePath = toPosix(path.relative(
    path.dirname(outputPath),
    testcase.pageFile.replace(/\.ts$/, ''),
  ));
  const pageAction = tools.find(tool =>
    tool.kind === 'action' &&
    tool.project === testcase.project &&
    tool.modulePath === modulePath &&
    tool.className === testcase.className &&
    tool.methodName === testcase.methodName,
  );
  if (!pageAction) {
    throw new Error(
      `${testcase.testcasePath}: ${testcase.className}.${testcase.methodName} ` +
      `is not a supported public Page Object action.`,
    );
  }

  const testcaseToolName = `${testcase.project}_run_natural_testcase_${toSnakeCase(testcase.title)}`;
  if (testcase.tool && testcase.tool !== testcaseToolName) {
    throw new Error(
      `${testcase.testcasePath}: metadata "tool" is "${testcase.tool}" but the generated name is "${testcaseToolName}".`,
    );
  }
  const actionParameters = new Map(pageAction.parameters.map(parameter => [parameter.name, parameter]));
  for (const parameterName of Object.keys(testcase.defaults)) {
    const parameter = actionParameters.get(parameterName);
    if (!parameter) {
      throw new Error(
        `${testcase.testcasePath}: defaults refers to unknown method parameter "${parameterName}".`,
      );
    }
    if (parameter.type !== 'string') {
      throw new Error(
        `${testcase.testcasePath}: default "${parameterName}" must map to a string method parameter.`,
      );
    }
  }
  let testcaseParameters = pageAction.parameters.filter(parameter =>
    !Object.hasOwn(testcase.defaults, parameter.name),
  );
  if (testcase.configSection) {
    const parameterNames = new Set(testcaseParameters.map(parameter => parameter.name));
    for (const parameterName of Object.keys(testcase.configMap)) {
      if (!parameterNames.has(parameterName)) {
        throw new Error(
          `${testcase.testcasePath}: configMap refers to unknown method parameter "${parameterName}".`,
        );
      }
    }
    const unmapped = testcaseParameters.filter(parameter => !testcase.configMap[parameter.name]);
    if (unmapped.length > 0) {
      throw new Error(
        `${testcase.testcasePath}: configMap is missing ${unmapped.map(parameter => `"${parameter.name}"`).join(', ')}.`,
      );
    }
    testcaseParameters = testcaseParameters.map(parameter => ({
      ...parameter,
      required: false,
      description:
        `${(parameter.description ?? parameter.name).replace(/[.!?]\s*$/, '')}. ` +
        `Optional override; otherwise uses ` +
        `EnvConfig.${testcase.configSection}.${testcase.configMap[parameter.name]}.`,
    }));
  } else if (Object.keys(testcase.configMap).length > 0) {
    throw new Error(`${testcase.testcasePath}: configMap requires a config field.`);
  }
  const requiredArgs = testcaseParameters
    .filter(parameter => parameter.required)
    .map(parameter => parameter.name);

  testcaseTools.push({ title: testcase.title, name: testcaseToolName, path: testcase.testcasePath });

  tools.push({
    ...pageAction,
    methodParameters: pageAction.parameters,
    parameters: testcaseParameters,
    name: testcaseToolName,
    description:
      `Run the testcase "${testcase.title}" end to end. ${testcase.description} ` +
      (testcase.configSection
        ? `Inputs default to EnvConfig.${testcase.configSection}; explicit overrides are optional. `
        : `Arguments: ${requiredArgs.join(', ') || 'none'}. `) +
      `Call this tool directly instead of running spec files or shell commands.`,
    kind: 'testcase-workflow',
    testcasePath: testcase.testcasePath,
    testcaseTitle: testcase.title,
    ...(Object.keys(testcase.defaults).length && { testcaseDefaults: testcase.defaults }),
    ...(testcase.configSection && {
      configSection: testcase.configSection,
      configMap: testcase.configMap,
    }),
  });
}

const testFiles = (INCLUDE_SPEC_TOOLS ? getTestFiles(testsRoot) : [])
  .filter(file => path.relative(testsRoot, file).split(path.sep)[0].startsWith('project_'))
  .sort((left, right) => compareStrings(toPosix(left), toPosix(right)));

for (const filePath of testFiles) {
  const relativePath = toPosix(path.relative(root, filePath));
  const project = path.relative(testsRoot, filePath).split(path.sep)[0];
  const playwrightProject = getPlaywrightProject(filePath);
  if (!playwrightProject) {
    warnings.push(`${relativePath}: no matching Playwright project profile; testcase tool not generated.`);
    continue;
  }
  const testName = toSnakeCase(path.basename(filePath, '.spec.ts'));

  tools.push({
    name: `${project}_run_playwright_spec_${testName}`,
    description:
      `Regression only: runs the Playwright spec file ${relativePath}. ` +
      `Not for natural-language Markdown testcases.`,
    project,
    playwrightProject,
    kind: 'run-test',
    testFile: relativePath,
    parameters: [],
  });
}

const projects = new Set(pageFiles.map(getProjectName));
for (const project of [...projects].sort(compareStrings)) {
  const entrypoint = projectEntrypoints.get(project);
  if (!entrypoint) {
    warnings.push(`${project}: no class has navigateTo(url) (own or inherited); ${project}_navigate not generated.`);
    continue;
  }
  tools.push({
    name: `${project}_navigate`,
    description: `Navigate the ${project} browser session to a URL before using its page object tools.`,
    project,
    ...entrypoint,
    kind: 'navigate',
    methodName: 'navigateTo',
    parameters: [{ name: 'url', type: 'string', required: true, description: 'Absolute URL to open.' }],
  });
}

// Name validation: duplicates, characters and length (reported together).
const seen = new Map();
const problems = [];
for (const tool of tools) {
  const origin = `${tool.modulePath}#${tool.methodName ?? tool.propertyName}`;
  if (seen.has(tool.name)) {
    problems.push(`Duplicate name "${tool.name}": ${seen.get(tool.name)} and ${origin}`);
  } else {
    seen.set(tool.name, origin);
  }
  if (!VALID_TOOL_NAME.test(tool.name)) problems.push(`Name with invalid characters: "${tool.name}"`);
  if (tool.name.length > MAX_TOOL_NAME_LENGTH) {
    problems.push(`Name is ${tool.name.length} characters (max ${MAX_TOOL_NAME_LENGTH}): "${tool.name}"`);
  }
}
if (problems.length > 0) throw new Error(`Invalid MCP tools:\n  ${problems.join('\n  ')}`);
if (tools.length === 0) {
  throw new Error(`No supported page object tools were found.${OPT_IN ? ' (--opt-in mode: is @mcp missing?)' : ''}`);
}

const content = [
  '// Generated by `npm run mcp:generate`. Do not edit by hand.',
  '/* eslint-disable */',
  "import type { GeneratedTool } from './types';",
  '',
  '// prettier-ignore',
  `export const generatedTools: GeneratedTool[] = ${JSON.stringify(tools, null, 2)};`,
  '',
].join('\n');

const previous = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : null;
if (previous === content) {
  console.log(`MCP tools up to date (${tools.length} tools).`);
} else {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, content);
  console.log(`Generated ${tools.length} MCP tools from ${pageFiles.length} page objects.`);
}

if (testcaseTools.length > 0) {
  console.log('\nTestcase tools (exact names to use in the prompt or the .md):');
  for (const item of testcaseTools) console.log(`  - ${item.name}  <-  ${item.path}`);
}
if (!INCLUDE_SPEC_TOOLS) console.log('\nSpec tools omitted (use --with-spec-tools to include them).');

if (skipped.length > 0) {
  console.warn(`\nSkipped (${skipped.length}):`);
  for (const item of skipped) console.warn(`  - ${item.where}: ${item.reason}`);
}
if (warnings.length > 0) {
  console.warn(`\nWarning (${warnings.length}):`);
  for (const warning of warnings) console.warn(`  - ${warning}`);
}
