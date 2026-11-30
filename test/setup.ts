import { beforeEach } from 'vitest';
import { installRequestGlobals, resetDw } from './dw/index.js';
import { registerCartridgeModules } from './resolver.ts';

registerCartridgeModules();
installRequestGlobals();
beforeEach(resetDw);
