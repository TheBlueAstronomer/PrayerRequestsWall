import {
    DEFAULT_MEM_LOG_INTERVAL_MS,
    MIN_MEM_LOG_INTERVAL_MS,
    formatMemoryLine,
    formatStartupLine,
    resolveMemLogIntervalMs,
    startProcessHealthLogging,
} from '@/lib/processHealth';

const MB = 1024 * 1024;

function mem(rssMb: number, heapUsedMb = 50): NodeJS.MemoryUsage {
    return {
        rss: rssMb * MB,
        heapTotal: 80 * MB,
        heapUsed: heapUsedMb * MB,
        external: 10 * MB,
        arrayBuffers: 5 * MB,
    };
}

describe('resolveMemLogIntervalMs', () => {
    it('defaults when unset, empty or unparseable', () => {
        expect(resolveMemLogIntervalMs(undefined)).toBe(DEFAULT_MEM_LOG_INTERVAL_MS);
        expect(resolveMemLogIntervalMs('')).toBe(DEFAULT_MEM_LOG_INTERVAL_MS);
        expect(resolveMemLogIntervalMs('  ')).toBe(DEFAULT_MEM_LOG_INTERVAL_MS);
        expect(resolveMemLogIntervalMs('five minutes')).toBe(DEFAULT_MEM_LOG_INTERVAL_MS);
    });

    it('treats an explicit 0 as "off"', () => {
        expect(resolveMemLogIntervalMs('0')).toBe(0);
    });

    it('floors tiny and negative values instead of flooding the log', () => {
        expect(resolveMemLogIntervalMs('5')).toBe(MIN_MEM_LOG_INTERVAL_MS);
        expect(resolveMemLogIntervalMs('-60000')).toBe(MIN_MEM_LOG_INTERVAL_MS);
    });

    it('keeps a sensible value as given', () => {
        expect(resolveMemLogIntervalMs('60000')).toBe(60_000);
    });
});

describe('log line format', () => {
    it('startup line carries pid, node version and the heap limit in MB', () => {
        const line = formatStartupLine(640 * MB);
        expect(line).toMatch(/^\[proc:start\] /);
        expect(line).toContain(`pid=${process.pid}`);
        expect(line).toContain(`node=${process.version}`);
        expect(line).toContain('heapLimitMb=640');
    });

    it('memory line rounds to whole MB and includes the peak', () => {
        const line = formatMemoryLine(mem(300.4), 512 * MB, 3600.6);
        expect(line).toBe(
            '[proc:mem] rssMb=300 peakRssMb=512 heapUsedMb=50 heapTotalMb=80 externalMb=10 arrayBuffersMb=5 uptimeS=3601',
        );
    });
});

describe('startProcessHealthLogging', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('logs a startup line and a first sample at once, then one sample per interval', () => {
        const lines: string[] = [];
        const readings = [mem(200), mem(450), mem(300)];
        const stop = startProcessHealthLogging(60_000, (l) => lines.push(l), () => readings.shift()!);

        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^\[proc:start\] /);
        expect(lines[1]).toContain('rssMb=200 peakRssMb=200');

        jest.advanceTimersByTime(60_000);
        expect(lines[2]).toContain('rssMb=450 peakRssMb=450');

        // The peak is a high-water mark: it does not fall back with rss.
        jest.advanceTimersByTime(60_000);
        expect(lines[3]).toContain('rssMb=300 peakRssMb=450');

        stop();
        jest.advanceTimersByTime(10 * 60_000);
        expect(lines).toHaveLength(4);
    });

    it('logs only the startup line when the interval is 0', () => {
        const lines: string[] = [];
        const read = jest.fn(() => mem(100));
        startProcessHealthLogging(0, (l) => lines.push(l), read);

        jest.advanceTimersByTime(60 * 60_000);
        expect(lines).toHaveLength(1);
        expect(read).not.toHaveBeenCalled();
    });
});
