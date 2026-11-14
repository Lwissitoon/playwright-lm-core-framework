const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function runNodeScript(scriptPath, args = []) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    if (result.error) console.error(`Unable to run ${scriptPath}: ${result.error.message}`);
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
}

runNodeScript(path.join(root, 'scripts', 'generate-mcp-tools.cjs'));
runNodeScript(path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'));

const server = spawn(process.execPath, [path.join(root, 'dist', 'mcp', 'server.js')], {
  cwd: root,
  stdio: 'inherit',
});

server.on('error', error => {
  console.error(`Unable to start the Playwright MCP server: ${error.message}`);
  process.exitCode = 1;
});
server.on('exit', (code, signal) => {
  if (signal) {
    console.error(`Playwright MCP server stopped by ${signal}.`);
    process.exitCode = 1;
  } else {
    process.exitCode = code ?? 1;
  }
});
