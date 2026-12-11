/**
 * The [file, args] pair that runs pnpm with `args` through execFileSync. On Windows `pnpm` is a
 * .cmd shim that execFileSync cannot start without a shell, so when the script was launched by
 * pnpm (npm_execpath points at its JS entry) node runs that entry directly on every platform.
 */
export function pnpmCommand(args, env = process.env) {
  const entry = env.npm_execpath;
  if (entry && /\.c?js$/.test(entry)) return [process.execPath, [entry, ...args]];
  return ["pnpm", args];
}
