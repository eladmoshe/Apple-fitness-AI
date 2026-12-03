import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const HOST = '127.0.0.1';
const PORT = 3000;

// Only serve the app through its loopback hostnames.
app.use((req, res, next) => {
    if (req.hostname !== 'localhost' && req.hostname !== HOST) {
        return res.status(403).send('Use http://localhost:3000 to open the app.');
    }
    const origin = req.get('origin');
    if (origin && origin !== `http://${req.get('host')}`) {
        return res.sendStatus(403);
    }
    next();
});

// Parse JSON bodies
app.use(express.json({ limit: '50mb' }));

// Serve static files from current directory
app.use(express.static('.'));

// Proxy endpoint for Claude API
app.post('/api/claude', async (req, res) => {
    try {
        const { apiKey, ...requestBody } = req.body;
        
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
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

export function startServer(port = PORT) {
    return app.listen(port, HOST);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    startServer().once('listening', () => {
        console.log(`Server running at http://localhost:${PORT}`);
    });
}
