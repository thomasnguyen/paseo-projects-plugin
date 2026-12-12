// The plugin typechecks without Node or DOM libs; the daemon subprocess has console.
declare const console: { error(...args: unknown[]): void };

/** Writes to the plugin logs (paseo plugin logs projects). */
export function logError(...args: unknown[]): void {
  console.error("[projects]", ...args);
}
