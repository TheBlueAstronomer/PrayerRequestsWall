import { createServer } from 'http';
import { parse } from 'url';
import next from 'next';
import { whatsappService } from './src/lib/whatsapp';
import { startProcessHealthLogging } from './src/lib/processHealth';

const dev = process.env.NODE_ENV !== 'production';
const hostname = 'localhost';
const port = 3000;
// when using middleware `hostname` and `port` must be provided below
const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

// Before prepare(), so every process start is on record even if Next.js never comes up.
// See src/lib/processHealth.ts for why: the container's restarts were otherwise silent.
startProcessHealthLogging();

app.prepare().then(() => {
    console.log('Initializing Next.js...');
    // Force WhatsApp Service initialization
    const ws = whatsappService;

    createServer(async (req, res) => {
        try {
            const parsedUrl = parse(req.url!, true);
            await handle(req, res, parsedUrl);
        } catch (err) {
            console.error('Error occurred handling', req.url, err);
            res.statusCode = 500;
            res.end('internal server error');
        }
    })
        .once('error', (err) => {
            console.error(err);
            process.exit(1);
        })
        .listen(port, () => {
            console.log(`> Ready on http://${hostname}:${port}`);
        });
});
