/** Message lookup bound to the merged i18n dictionaries (kept separate so format.ts stays pure). */
import { messages } from '../i18n/index.ts';
import type { Lookup } from './format.ts';

export const lookupMessage: Lookup = (key) => messages.en[key];
