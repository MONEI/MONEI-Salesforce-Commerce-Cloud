import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect } from 'vitest';
import { installRequestGlobals, resetDw } from './dw/index.js';
import { registerCartridgeModules } from './resolver.ts';

registerCartridgeModules();
installRequestGlobals();
beforeEach(resetDw);
const Transaction = createRequire(import.meta.url)('dw/system/Transaction');
afterEach(() => expect(Transaction.pendingConflicts(), 'unconsumed transaction conflicts').toBe(0));
