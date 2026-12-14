require('./env');

const logger = require('./logger');

const { createServer } = require("node:http");
const next = require("next");
const { Server } = require("socket.io");

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOSTNAME;
const port = Number(process.env.PORT);

const app = next({ dev, hostname, port });
const nextHandler = app.getRequestHandler();

/**
 * Compress responses (gzip/deflate when the client asks for it). `next start` does this; a custom server like
 * this one has to do it itself, so every response went out uncompressed: an import pulls the other editor's
 * whole data key library and its scripts (megabytes of JSON) twice, once for the preview and once for the
 * import. Images and other binary types are left alone (the middleware only compresses compressible types).
 * Set DISABLE_COMPRESSION=true to turn it off (a proxy in front that already compresses does not need it, but
 * it does no harm either: a proxy passes an already-compressed response through).
 */
function loadCompression() {
    if (`${process.env.DISABLE_COMPRESSION}` === 'true') return null;
    for (const name of ['compression', 'next/dist/compiled/compression']) {
        let compression;
        try {
            compression = require(name);
        } catch (e) {
            continue; // try the next one
        }
        // Next sets Content-Type as an array (['application/json']), which the default filter does not recognise
        // as compressible: without this, nothing Next sends was compressed.
        const filter = (req, res) => {
            const type = res.getHeader('Content-Type');
            if (Array.isArray(type)) res.setHeader('Content-Type', type.join(', '));
            return compression.filter(req, res);
        };
        return compression({ filter });
    }
    logger.error('Response compression is not available (no compression module found); responses are sent uncompressed.');
    return null;
}
const compress = loadCompression();

/** @type {import('node:http').RequestListener} */
const handler = !compress ? nextHandler : (req, res) => compress(req, res, () => nextHandler(req, res));

/** @type {Record<string, any>} */
const socketEvents = {};
globalThis.socketEvents = socketEvents;

app.prepare().then(() => {
    const httpServer = createServer(handler);

    const io = new Server(httpServer, {
        cors: '*',
        maxHttpBufferSize: 1e7,
        pingTimeout: 60000,
    });

    io.on("connection", (socket) => {
        logger.log('Client connected');

        const onEvent = (eventName, ...args) => {
            const cb = args.filter(arg => typeof arg === 'function')[0];
            args = args.filter(arg => typeof arg !== 'function');
            io.emit(eventName, ...args);
            if (cb) cb({ status: 'ok', });
        };

        socket.on('data_changed', (...args) => onEvent('data_changed', ...args));
        socket.on('mode_changed', (...args) => onEvent('mode_changed', ...args));
        socket.on('update_system', (...args) => onEvent('update_system', ...args));
        socket.on('file_uploaded', (...args) => onEvent('file_uploaded', ...args));
        socket.on('files_deleted', (...args) => onEvent('files_deleted', ...args));
        socket.on('in_progress', (...args) => {
            const [requestKey, action, loading] = args;
            socketEvents[requestKey] = socketEvents[requestKey] || [];
            socketEvents[requestKey].push([action, loading].join('__'));
            onEvent(requestKey, action, loading);
        });
    });

    httpServer
        .once("error", (err) => {
            logger.error(err);
            process.exit(1);
        })
        .listen(port, () => {
            logger.log(`> Ready on http://${hostname}:${port}`);
        });
});
