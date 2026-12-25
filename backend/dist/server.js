import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { connect } from './db/client.js';
const config = loadConfig();
const { db, close } = connect(config.DATABASE_URL, config.DATABASE_POOL_MAX);
const app = await buildApp(config, db);
let stopping = false;
const stop = async () => {
    if (stopping)
        return;
    stopping = true;
    await app.close();
    await close();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
try {
    await app.listen({ host: config.HOST, port: config.PORT });
}
catch (e) {
    app.log.fatal(e);
    await stop();
    process.exitCode = 1;
}
