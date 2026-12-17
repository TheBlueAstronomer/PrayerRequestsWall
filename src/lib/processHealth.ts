import v8 from 'node:v8';

/**
 * Process-level memory visibility for the production server.
 *
 * Why this exists: since late October 2026 the tribeprayer.org /api/health uptime check
 * has failed in short bursts (14 s to ~3 min, about 26 times up to 2026-12-11, all in
 * Indian daytime, more often each week). An outage that short and self-healing is what
 * `restart: always` looks like after the container dies and comes back. Next.js's own
 * server installs process handlers that log, and do not exit on, unhandled rejections
 * and uncaught exceptions (next/dist/server/next-server.js, installProcessErrorHandlers),
 * so a JS error does not kill this process. What does kill it silently is the kernel:
 * the cgroup OOM killer sends SIGKILL at mem_limit, and nothing is logged by the app.
 *
 * These two lines make the next incident diagnosable from Cloud Logging alone:
 *   [proc:start]  one per process start. Each restart becomes a timestamped line that can
 *                 be lined up against the uptime alerts, and it records the V8 heap limit
 *                 actually in force, so a NODE_OPTIONS typo is visible.
 *   [proc:mem]    a periodic sample of rss / heap / external, with the peak rss seen since
 *                 start. A steady climb points at a leak; a flat line that dies at once
 *                 points at a spike (one request or one burst of WhatsApp work).
 */

const MB = 1024 * 1024;

/** Five minutes: ~288 short lines a day, negligible against the Cloud Logging bill. */
export const DEFAULT_MEM_LOG_INTERVAL_MS = 5 * 60 * 1000;

/** A sampler faster than this is a typo, not a setting; it would flood the log. */
export const MIN_MEM_LOG_INTERVAL_MS = 10 * 1000;

type Log = (line: string) => void;

function toMb(bytes: number): number {
    return Math.round(bytes / MB);
}

/**
 * Reads PROC_MEM_LOG_INTERVAL_MS. Unset, empty or unparseable falls back to the default;
 * an explicit 0 disables sampling; anything else is floored at MIN_MEM_LOG_INTERVAL_MS
 * (a negative number lands here too, rather than making a timer that fires constantly).
 */
export function resolveMemLogIntervalMs(raw: string | undefined): number {
    if (raw === undefined || raw.trim() === '') return DEFAULT_MEM_LOG_INTERVAL_MS;
    const n = Number(raw);
    if (Number.isNaN(n)) return DEFAULT_MEM_LOG_INTERVAL_MS;
    if (n === 0) return 0;
    return Math.max(MIN_MEM_LOG_INTERVAL_MS, n);
}

export function formatStartupLine(heapLimitBytes: number = v8.getHeapStatistics().heap_size_limit): string {
    return `[proc:start] pid=${process.pid} node=${process.version} heapLimitMb=${toMb(heapLimitBytes)} nodeOptions="${process.env.NODE_OPTIONS ?? ''}"`;
}

export function formatMemoryLine(m: NodeJS.MemoryUsage, peakRssBytes: number, uptimeSeconds: number): string {
    return (
        `[proc:mem] rssMb=${toMb(m.rss)} peakRssMb=${toMb(peakRssBytes)}` +
        ` heapUsedMb=${toMb(m.heapUsed)} heapTotalMb=${toMb(m.heapTotal)}` +
        ` externalMb=${toMb(m.external)} arrayBuffersMb=${toMb(m.arrayBuffers)}` +
        ` uptimeS=${Math.round(uptimeSeconds)}`
    );
}

/**
 * Logs the startup line, then a memory line every `intervalMs` (0 = startup line only).
 * The timer is unref'd so it can never be the thing that keeps the process alive during
 * shutdown. Returns a stop function, used by tests.
 */
export function startProcessHealthLogging(
    intervalMs: number = resolveMemLogIntervalMs(process.env.PROC_MEM_LOG_INTERVAL_MS),
    log: Log = (line) => console.log(line),
    readMemory: () => NodeJS.MemoryUsage = () => process.memoryUsage(),
): () => void {
    log(formatStartupLine());
    if (intervalMs <= 0) return () => {};

    let peakRss = 0;
    const sample = () => {
        const m = readMemory();
        if (m.rss > peakRss) peakRss = m.rss;
        log(formatMemoryLine(m, peakRss, process.uptime()));
    };
    // One sample straight away, so the baseline after boot is on record even if the
    // process dies before the first interval.
    sample();

    const timer = setInterval(sample, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
}
