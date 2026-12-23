/** Executado pelo Next.js uma vez, quando o servidor inicia. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startScheduler } = await import("./lib/scheduler");
    const { startNotifier } = await import("./lib/notifier");
    startNotifier();
    startScheduler();
  }
}
