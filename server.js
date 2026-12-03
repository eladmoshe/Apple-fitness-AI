import express from 'express';
import { once } from 'node:events';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.use((req, res, next) => {
    res.set({
        'Content-Security-Policy': "frame-ancestors 'none'",
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Resource-Policy': 'same-origin'
    });
    if (req.hostname !== 'localhost' && req.hostname !== '127.0.0.1') {
        return res.status(403).send('Use http://localhost:3000 to open the app.');
    }
    const origin = req.get('origin');
    if ((origin || req.method === 'POST') && origin !== `http://${req.get('host')}`) {
        return res.sendStatus(403);
    }
    next();
});

// Parse JSON bodies
app.use(express.json({ limit: '50mb' }));

// Only the application pages and assets belong on the local web server.
app.get(['/styles.css', '/claude-api.js', '/image-storage.js', '/app.js'], (req, res) => {
    res.sendFile(req.path.slice(1), { root: __dirname });
});

// Proxy endpoint for Claude API
app.post('/api/claude', async (req, res) => {
    try {
        const { apiKey: suppliedKey, ...requestBody } = req.body ?? {};
        const apiKey = typeof suppliedKey === 'string' ? suppliedKey.trim() : '';
        if (!/^[\x21-\x7e]+$/.test(apiKey)) {
            return res.status(400).json({ error: 'A Claude API key is required.' });
        }
        
        const fetch = await import('node-fetch').then(module => module.default);
        
        const response = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            redirect: 'error',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
            const errorText = await response.text();
            return res.status(response.status).json({ 
                error: `API request failed: ${response.status}`,
                details: errorText
            });
        }

        const data = await response.json();
        res.json(data);
    } catch (error) {
        console.error('Server error:', error);
        res.status(500).json({ 
            error: 'Server error', 
            message: error.message 
        });
    }
});

// Serve the main HTML file
app.get(['/', '/index.html'], (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

export async function startServer(port = PORT) {
    const ipv4 = app.listen(port, '127.0.0.1');
    await once(ipv4, 'listening');

    // localhost can resolve to either family. Keep both loopback addresses on
    // the same port so the browser reaches this app whichever address it picks.
    try {
        const ipv6 = app.listen(ipv4.address().port, '::1');
        await once(ipv6, 'listening');
        return [ipv4, ipv6];
    } catch (error) {
        if (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL') {
            return [ipv4];
        }
        await new Promise(resolve => ipv4.close(resolve));
        throw error;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    await startServer();
    console.log(`Server running at http://localhost:${PORT}`);
}
