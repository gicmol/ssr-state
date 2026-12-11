const http = require('http');
const { exec } = require('child_process');

const cmd = `ifconfig | awk '
/^[a-zA-Z0-9]+:/ { iface=$1 }
/inet 10\\./ { print iface, $2 }
'`;

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');

    if (req.url !== '/ip') {
        res.statusCode = 404;
        return res.end(JSON.stringify({ ok: false, error: 'not found' }));
    }

    // Отримуємо IP та User-Agent
    const userIp = req.socket.remoteAddress || '127.0.0.1';
    const userAgent = req.headers['user-agent'] || 'unknown';

    exec(cmd, (err, stdout) => {
        if (err) {
            res.statusCode = 500;
            return res.end(JSON.stringify({ ok: false, error: err.message }));
        }
        const list = stdout.trim().split('\n').filter(Boolean).map(line => {
            const [iface, ip] = line.split(' ');
            return { iface: iface.replace(':', ''), ip };
        });

        // Повертаємо userIp та userAgent
        res.end(JSON.stringify({ ok: true, list, userIp, userAgent }));
    });
});

server.listen(3111, '127.0.0.1', () => {
    console.log('Listening on http://127.0.0.1:3111');
});