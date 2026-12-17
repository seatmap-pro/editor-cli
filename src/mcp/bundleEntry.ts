import { CliError, EXIT_FAILURE } from '../cli/errors.js';
import { configureOutput, fail } from '../cli/output.js';
import { bundleLaunchOptions } from './bundleConfig.js';
import { launchMcpServer } from './launch.js';

configureOutput({ json: true });

try {
  await launchMcpServer(bundleLaunchOptions(process.env), process.stdin, process.stdout);
} catch (error) {
  fail(
    error instanceof Error ? error.message : String(error),
    error instanceof CliError ? error.hint : undefined,
  );
  process.exitCode = error instanceof CliError ? error.exitCode : EXIT_FAILURE;
}
