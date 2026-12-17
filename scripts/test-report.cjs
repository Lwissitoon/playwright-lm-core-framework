const { spawnSync } = require('node:child_process');

const isWindows = process.platform === 'win32';
const npmCommand = isWindows ? 'npm.cmd' : 'npm';

function runNpm(args) {
  const result = spawnSync(npmCommand, args, {
    stdio: 'inherit',
    shell: isWindows,
  });

  if (result.error) {
    console.error(`Failed to run npm ${args.join(' ')}:`, result.error);
    return 1;
  }

  return result.status ?? 1;
}

if (runNpm(['run', 'clear:reports']) !== 0) {
  process.exitCode = 1;
} else {
  const testExitCode = runNpm(['test']);
  const reportExitCode = runNpm(['run', 'report:generate']);
  process.exitCode = reportExitCode || testExitCode;
}
