const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sourceRoot = path.join(root, 'src');
const outputPath = path.join(root, 'CODEMAP.md');

function getSourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return entry.name === 'storage' ? [] : getSourceFiles(entryPath);
      }
      return entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')
        ? [entryPath]
        : [];
    });
}

function relativePath(filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function getExportNames(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          names.add(element.name.text);
        }
      } else if (!statement.exportClause) {
        names.add('*');
      }
      continue;
    }

    if (!statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    } else if (
      ts.isClassDeclaration(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      if (statement.name) names.add(statement.name.text);
    } else if (ts.isExportAssignment(statement)) {
      names.add('default');
    }
  }
  return [...names].sort();
}

function getImports(sourceFile) {
  return sourceFile.statements
    .filter(ts.isImportDeclaration)
    .map(statement => statement.moduleSpecifier.text)
    .sort();
}

function getPlaywrightProfiles() {
  const configPath = path.join(root, 'playwright.config.ts');
  if (!fs.existsSync(configPath)) return [];

  const sourceFile = ts.createSourceFile(
    configPath,
    fs.readFileSync(configPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const profiles = [];

  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const properties = new Map(
        node.properties
          .filter(ts.isPropertyAssignment)
          .filter(property => ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
          .map(property => [property.name.text, property.initializer]),
      );
      const name = properties.get('name');
      if (name && ts.isStringLiteral(name) && properties.has('testMatch')) {
        const testMatch = properties.get('testMatch');
        const dependencies = properties.get('dependencies');
        profiles.push({
          name: name.text,
          testMatch: testMatch.getText(sourceFile),
          dependencies: dependencies?.getText(sourceFile),
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return profiles;
}

const files = getSourceFiles(sourceRoot)
  .sort((left, right) => relativePath(left).localeCompare(relativePath(right)))
  .map(filePath => {
    const text = fs.readFileSync(filePath, 'utf8');
    const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);
    return {
      path: relativePath(filePath),
      exports: getExportNames(sourceFile),
      imports: getImports(sourceFile),
    };
  });

const tree = [];
for (const file of files) {
  const parts = file.path.split('/');
  let level = tree;
  for (const part of parts.slice(1, -1)) {
    let directory = level.find(entry => entry.name === part && entry.children);
    if (!directory) {
      directory = { name: part, children: [] };
      level.push(directory);
    }
    level = directory.children;
  }
  level.push({ name: parts.at(-1), path: file.path });
}

function renderTree(entries, depth = 0) {
  return entries
    .map(entry => entry.children
      ? `${'  '.repeat(depth)}- \`${entry.name}/\`\n${renderTree(entry.children, depth + 1)}`
      : `${'  '.repeat(depth)}- [\`${entry.name}\`](./${entry.path})`)
    .join('\n');
}

const profileLines = getPlaywrightProfiles().map(profile => {
  const dependency = profile.dependencies ? `; depends on ${profile.dependencies}` : '';
  return `- **${profile.name}** — \`${profile.testMatch}\`${dependency}`;
});

const moduleSections = files.map(file => {
  const exports = file.exports.length ? file.exports.map(name => `\`${name}\``).join(', ') : 'None';
  const imports = file.imports.length
    ? file.imports.map(name => `\`${name}\``).join(', ')
    : 'None';
  return `### [\`${file.path}\`](./${file.path})\n\n- Exports: ${exports}\n- Imports: ${imports}`;
});

const content = [
  '# Code map',
  '',
  '> Generated by `npm run codemap`. Do not edit by hand.',
  '',
  'This map is derived from the TypeScript AST. It lists source files, exported symbols, imports, and Playwright profiles; it does not include file contents or local storage state.',
  '',
  '## Source tree',
  '',
  '```text',
  'src/',
  renderTree(tree),
  '```',
  '',
  '## Playwright profiles',
  '',
  ...(profileLines.length ? profileLines : ['No profiles with `name` and `testMatch` were found in `playwright.config.ts`.']),
  '',
  '## Modules',
  '',
  ...moduleSections.flatMap(section => [section, '']),
].join('\n');

fs.writeFileSync(outputPath, content);
console.log(`Generated ${relativePath(outputPath)} (${files.length} TypeScript source files).`);
