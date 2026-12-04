import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const extension = process.env.DRILLWISE_EXTENSION_DIR || fileURLToPath(new URL('../../../drill-wise/', import.meta.url));
const config = pathToFileURL(path.resolve(extension, 'scripts/sound-player/vite.config.mjs'));
export default (await import(config.href)).default;
